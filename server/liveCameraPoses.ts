import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { validateLiveCameraPose, type LiveCameraPose } from '../src/liveCameraTypes.ts';
import { assertSameOrigin, boundedJson, HttpBoundaryError, privateJson } from './httpBoundary.ts';
import { revalidateManagementActor } from './management/actorContext.ts';

type HasCamera = (id: string) => boolean | Promise<boolean>;
const route = '/api/live-camera-poses';
const projectId = 'safety:project';
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const maxBytes = 1024 * 1024;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const revision = (pose: LiveCameraPose) => createHash('sha256').update(JSON.stringify(pose)).digest('hex');

function authorize(req: IncomingMessage, writing: boolean) {
  let actor;
  try { actor = revalidateManagementActor(req); } catch (error) {
    throw new HttpBoundaryError((error as { status?: number }).status === 401 ? 401 : 403, '当前项目会话已变化，请重新打开机位设置。');
  }
  if (!actor) throw new HttpBoundaryError(401, '请先登录后查看摄像头机位。');
  if (actor.taskIds !== undefined || !actor.permissions.includes('media')) throw new HttpBoundaryError(403, '当前账号没有全项目视频访问权限。');
  if (writing && !actor.permissions.includes('resource')) throw new HttpBoundaryError(403, '当前账号没有机位编辑权限。');
  return actor.id;
}

export function createLiveCameraPoses(storageRoot: string, hasCamera: HasCamera) {
  const directory = join(resolve(storageRoot), 'live-monitoring');
  const file = join(directory, 'poses.json');
  let queue: Promise<unknown> = Promise.resolve();

  async function checkDirectory(create: boolean) {
    if (create) await mkdir(directory, { recursive: true });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new HttpBoundaryError(422, '机位存储目录无效。');
  }
  async function read(): Promise<Map<string, LiveCameraPose>> {
    try {
      await checkDirectory(false);
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw new Error();
      const handle = await open(file, 'r');
      try {
        const data = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < data.length) {
          const part = await handle.read(data, length, data.length - length, length);
          if (!part.bytesRead) break;
          length += part.bytesRead;
        }
        if (length !== info.size) throw new Error();
        const value = JSON.parse(data.toString('utf8', 0, length));
        if (value?.version !== 1 || value.projectId !== projectId || !value.poses || typeof value.poses !== 'object' || Array.isArray(value.poses)) throw new Error();
        return new Map(Object.entries(value.poses).map(([id, pose]) => {
          if (!idPattern.test(id)) throw new Error();
          return [id, validateLiveCameraPose(pose)];
        }));
      } finally { await handle.close(); }
    } catch (error) {
      if (missing(error)) return new Map();
      throw new HttpBoundaryError(422, '机位存档无法读取，请检查文件后重试。');
    }
  }
  async function write(poses: Map<string, LiveCameraPose>, recheck: () => void) {
    const content = JSON.stringify({ version: 1, projectId, poses: Object.fromEntries(poses) });
    if (Buffer.byteLength(content) > maxBytes) throw new HttpBoundaryError(413, '摄像头机位存档已超出大小限制。');
    await checkDirectory(true);
    const temporary = join(directory, `.${randomUUID()}.pending`);
    const handle = await open(temporary, 'wx', 0o600);
    try {
      try { await handle.writeFile(content, 'utf8'); await handle.sync(); } finally { await handle.close(); }
      recheck();
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }
  async function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== route && !url.pathname.startsWith(route + '/')) return next();
    try {
      assertSameOrigin(req);
      const writing = req.method === 'PUT';
      const actorId = authorize(req, writing);
      const recheck = () => {
        if (authorize(req, writing) !== actorId || req.aborted || res.destroyed) throw new HttpBoundaryError(403, '机位请求已失效。');
      };
      if (url.searchParams.has('projectId') && url.searchParams.get('projectId') !== projectId) throw new HttpBoundaryError(403, '当前项目没有关联这些摄像头。');
      if (req.method === 'GET' && url.pathname === route) {
        await queue.catch(() => undefined);
        const saved = await read();
        const visible = new Map<string, LiveCameraPose>();
        for (const [id, pose] of saved) if (await hasCamera(id)) visible.set(id, pose);
        const revisions = Object.fromEntries([...visible].map(([id, pose]) => [id, revision(pose)]));
        recheck();
        return privateJson(res, 200, { poses: Object.fromEntries(visible), revisions });
      }
      if (!writing) throw new HttpBoundaryError(405, '不支持此机位操作。');
      if (req.headers['x-cesium-library'] !== '1') throw new HttpBoundaryError(403, '缺少本机应用请求标识。');
      const id = url.pathname.slice(route.length + 1);
      if (!idPattern.test(id) || !await hasCamera(id)) throw new HttpBoundaryError(404, '找不到此摄像头。');
      const raw = await boundedJson(req, 4096);
      let pose: LiveCameraPose;
      try { pose = validateLiveCameraPose(raw); } catch (error) { throw new HttpBoundaryError(400, (error as Error).message); }
      const save = queue.catch(() => undefined).then(async () => {
        recheck();
        const saved = await read();
        const existing = saved.get(id);
        if ((req.headers['if-none-match'] === '*' && existing) ||
            (req.headers['if-match'] !== undefined && (!existing || req.headers['if-match'] !== `"${revision(existing)}"`))) {
          throw new HttpBoundaryError(412, '其他窗口已更新此机位，请重新载入后再调整。');
        }
        if (!await hasCamera(id)) throw new HttpBoundaryError(404, '此摄像头已从当前项目移除。');
        saved.set(id, pose);
        await write(saved, recheck);
      });
      queue = save;
      await save;
      return privateJson(res, 200, { pose, revision: revision(pose) });
    } catch (error) {
      privateJson(res, error instanceof HttpBoundaryError ? error.status : 500, {
        error: error instanceof HttpBoundaryError ? error.message : '机位服务暂时不可用，请重试。',
      });
    }
  }
  return { middleware, file };
}

export function liveCameraPosesPlugin(hasCamera: HasCamera): Plugin {
  let root = process.cwd();
  const mount = (server: { middlewares: { use: (handler: ReturnType<typeof createLiveCameraPoses>['middleware']) => void } }) => {
    const storageRoot = process.env.CESIUM_DATA_DIR || join(root, 'project-data');
    server.middlewares.use(createLiveCameraPoses(storageRoot, hasCamera).middleware);
  };
  return { name: 'live-camera-poses', configResolved(config) { root = config.root; }, configureServer: mount, configurePreviewServer: mount };
}
