import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { revalidateManagementActor } from './management/actorContext.ts';
import { assertSameOrigin, boundedJson, HttpBoundaryError, privateJson } from './httpBoundary.ts';
import { assertPipelineId, assertPipelineProject, PIPELINE_PROJECT_ID, validatePipelineList, validatePipelinePlan } from '../src/undergroundPipelines/definition.ts';
import { PIPELINE_LIMITS, type PipelineListResponse, type PipelineMutation, type PipelinePlan } from '../src/undergroundPipelines/types.ts';

type Options = {
  storageRoot: string;
  /** Atomic replace boundary, injectable for isolated filesystem-failure tests. */
  replaceFile?: (temporary: string, destination: string) => Promise<void>;
};
class PipelineError extends HttpBoundaryError {
  constructor(status: number, message: string, readonly current?: PipelinePlan) { super(status, message); }
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const empty = (): PipelineListResponse => ({ version: 1, projectId: PIPELINE_PROJECT_ID, plans: [] });

/** Independent project document. No management SQL or source assets are modified. */
export function createUndergroundPipelines(options: Options) {
  const root = join(resolve(options.storageRoot), 'underground-pipelines');
  const file = join(root, 'safety-project.json');
  let queue: Promise<unknown> = Promise.resolve();
  async function directory(create: boolean): Promise<boolean> {
    if (create) await mkdir(root, { recursive: true });
    try { const info = await lstat(root); if (!info.isDirectory() || info.isSymbolicLink()) throw new PipelineError(422, '管线存储目录无效，原记录保留'); return true; }
    catch (error) { if (!create && missing(error)) return false; throw error; }
  }
  async function read(): Promise<PipelineListResponse> {
    if (!await directory(false)) return empty();
    try {
      const info = await lstat(file); if (!info.isFile() || info.isSymbolicLink() || info.size > PIPELINE_LIMITS.documentBytes) throw new PipelineError(422, '管线存档不可读取或超过大小限制，原记录保留');
      const handle = await open(file, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(info.size + 1, PIPELINE_LIMITS.documentBytes + 1)); let size = 0;
        while (size < buffer.length) { const result = await handle.read(buffer, size, buffer.length - size, size); if (!result.bytesRead) break; size += result.bytesRead; }
        if (size > info.size || size > PIPELINE_LIMITS.documentBytes) throw new Error('管线存档读取期间发生变化或超过大小限制');
        return validatePipelineList(JSON.parse(buffer.subarray(0, size).toString('utf8')));
      } finally { await handle.close(); }
    } catch (error) {
      if (missing(error)) return empty();
      if (error instanceof PipelineError) throw error;
      throw new PipelineError(422, '管线存档损坏或版本不受支持，不能覆盖原记录');
    }
  }
  async function write(value: PipelineListResponse, checkAccess: () => void): Promise<void> {
    const content = JSON.stringify(validatePipelineList(value));
    await directory(true);
    const temporary = join(root, `.${randomUUID()}.pending`);
    let committed = false;
    try {
      const handle = await open(temporary, 'wx');
      try { await handle.writeFile(content, 'utf8'); await handle.sync(); } finally { await handle.close(); }
      checkAccess();
      await (options.replaceFile ?? rename)(temporary, file); committed = true;
    } finally { if (!committed) await rm(temporary, { force: true }).catch(() => undefined); }
  }
  function mutation(value: unknown): PipelineMutation {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PipelineError(400, '管线操作无效');
    const v = value as Record<string, unknown>;
    const keys = v.operation === 'upsert' ? ['operation', 'projectId', 'expectedRevision', 'plan'] : v.operation === 'delete' ? ['operation', 'projectId', 'expectedRevision', 'id'] : [];
    if (!keys.length || Object.keys(v).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(v, k))) throw new PipelineError(400, '管线操作字段无效');
    try {
      assertPipelineProject(v.projectId);
      if (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < (v.operation === 'upsert' ? 0 : 1)) throw new Error('预期修订号无效');
      if (v.operation === 'upsert') { const plan = validatePipelinePlan(v.plan); if (plan.revision !== Number(v.expectedRevision) + 1) throw new Error('管线修订必须连续递增'); return { operation: 'upsert', projectId: v.projectId, expectedRevision: Number(v.expectedRevision), plan }; }
      assertPipelineId(v.id); return { operation: 'delete', projectId: v.projectId, expectedRevision: Number(v.expectedRevision), id: v.id };
    } catch (error) { throw new PipelineError(400, error instanceof Error ? error.message : '管线操作参数无效'); }
  }
  async function mutate(value: unknown, checkAccess: () => void): Promise<{ plan: PipelinePlan } | { ok: true }> {
    const command = mutation(value);
    const run = queue.catch(() => undefined).then(async () => {
      checkAccess();
      const document = await read(), id = command.operation === 'upsert' ? command.plan.id : command.id;
      const index = document.plans.findIndex(p => p.id === id), current = document.plans[index];
      if ((current?.revision ?? 0) !== command.expectedRevision) throw new PipelineError(409, '管线已被修改或移除，请刷新后重试；当前草稿保留', current);
      if (command.operation === 'delete') {
        if (!current) throw new PipelineError(404, '管线记录不存在');
        document.plans.splice(index, 1); await write(document, checkAccess); return { ok: true } as const;
      }
      if (current && command.plan.createdAt !== current.createdAt) throw new PipelineError(400, '不能更改管线创建时间');
      const plan = { ...command.plan, updatedAt: new Date().toISOString() };
      if (Date.parse(plan.createdAt) > Date.now()) throw new PipelineError(400, '管线创建时间无效');
      if (index < 0) document.plans.push(plan); else document.plans[index] = plan;
      try { validatePipelineList(document); } catch (error) { throw new PipelineError(400, error instanceof Error ? error.message : '管线存档超出预算'); }
      await write(document, checkAccess); return { plan };
    });
    queue = run; return run;
  }
  function authorize(req: IncomingMessage, writing: boolean): void {
    let actor: ReturnType<typeof revalidateManagementActor>;
    try { actor = revalidateManagementActor(req); }
    catch (error) { throw new PipelineError((error as { status?: number })?.status === 401 ? 401 : 403, '项目会话或访问权限已变化，请重新登录并核对权限'); }
    if (!actor) throw new PipelineError(401, '请先登录后访问地下管线');
    if (actor.taskIds !== undefined || !actor.permissions.includes('models') || !actor.permissions.includes('files')) throw new PipelineError(403, '地下管线需要全项目模型及文件访问权限');
    if (writing && !actor.permissions.includes('resource')) throw new PipelineError(403, '当前账号没有管线编辑权限');
  }
  async function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost'); if (!url.pathname.startsWith('/__underground-pipelines')) { next(); return; }
    try {
      if (url.pathname !== '/__underground-pipelines') throw new PipelineError(404, '管线接口不存在');
      assertSameOrigin(req);
      authorize(req, req.method !== 'GET');
      if (req.method === 'GET') {
        try { assertPipelineProject(url.searchParams.get('projectId')); } catch { throw new PipelineError(403, '当前项目尚未关联受控工程模型，不能访问地下管线'); }
        await queue.catch(() => undefined); const result = await read(); authorize(req, false); return privateJson(res, 200, result);
      }
      if (req.method !== 'POST') throw new PipelineError(405, '地下管线接口不支持此操作');
      if (req.headers['x-cesium-library'] !== '1') throw new PipelineError(403, '缺少本机应用请求标识');
      const value = await boundedJson(req, PIPELINE_LIMITS.documentBytes);
      if ((value as { projectId?: unknown } | null)?.projectId !== PIPELINE_PROJECT_ID) throw new PipelineError(403, '当前项目尚未关联受控工程模型，不能保存地下管线');
      return privateJson(res, 200, await mutate(value, () => authorize(req, true)));
    } catch (error) {
      privateJson(res, error instanceof HttpBoundaryError ? error.status : 500, {
        error: error instanceof HttpBoundaryError ? error.message : '管线存储失败，原记录和当前草稿保留',
        ...(error instanceof PipelineError && error.current ? { current: error.current } : {}),
      });
    }
  }
  return { middleware, root, file };
}

export function undergroundPipelinesPlugin(): Plugin {
  let root = process.cwd();
  const mount = (server: { middlewares: { use: (handler: ReturnType<typeof createUndergroundPipelines>['middleware']) => void } }) => {
    server.middlewares.use(createUndergroundPipelines({ storageRoot: process.env.CESIUM_DATA_DIR || join(root, 'project-data') }).middleware);
  };
  return { name: 'underground-pipelines', configResolved(config) { root = config.root; }, configureServer: mount, configurePreviewServer: mount };
}
