import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { assertSameOrigin, HttpBoundaryError, privateJson } from './httpBoundary.ts';
import { loadLiveCameraSources, type LiveCameraSources } from './liveCameraSources.ts';
import { revalidateManagementActor } from './management/actorContext.ts';
import { maximumLiveCameraStreams } from '../src/liveCameraTypes.ts';

export function liveCameraConfigPath() {
  return process.env.CESIUM_LIVE_CAMERA_CONFIG || join(process.env.CESIUM_DATA_DIR || join(process.cwd(), 'project-data'), 'live-cameras', 'sources.local.json');
}
export async function hasLiveCamera(id: string) {
  return (await loadLiveCameraSources(liveCameraConfigPath())).cameras.some(camera => camera.id === id);
}

const boundary = 'cesium-live';

export function startLiveCameraProcess(ffmpeg: string, url: string) {
  // ffconcat supplies RTSP credentials through an anonymous pipe. Neither the
  // process command line nor a temporary media file contains the live URL.
  const environment = { ...process.env };
  delete environment.FFREPORT;
  const child = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'quiet', '-nostdin', '-f', 'concat', '-safe', '0',
    '-protocol_whitelist', 'pipe,tcp,rtsp', '-i', 'pipe:0', '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', "fps=8,scale=w='min(1280,iw)':h=-2", '-c:v', 'mjpeg', '-q:v', '5', '-threads', '2',
    '-f', 'mpjpeg', '-boundary_tag', boundary, '-flush_packets', '1', 'pipe:1',
  ], { env: environment, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => { /* Early FFmpeg failure is handled by error/close. */ });
  child.stdin.end("ffconcat version 1.0\nfile '" + url.replaceAll("'", "'\\''") + "'\noption rtsp_transport tcp\noption timeout 8000000\n");
  return child;
}

function requireViewer(req: IncomingMessage) {
  let actor;
  try { actor = revalidateManagementActor(req); }
  catch (error) { throw new HttpBoundaryError((error as { status?: number }).status === 401 ? 401 : 403, '监控访问权限已变化，请重新登录并核对权限'); }
  if (!actor) throw new HttpBoundaryError(401, '请先登录后查看现场监控');
  if (actor.taskIds !== undefined || !actor.permissions.includes('media')) throw new HttpBoundaryError(403, '现场实况需要全项目媒体权限');
}

export function createLiveCameraMiddleware({
  load = () => loadLiveCameraSources(liveCameraConfigPath()),
  start = startLiveCameraProcess,
}: {
  load?: () => Promise<LiveCameraSources>;
  start?: typeof startLiveCameraProcess;
} = {}) {
  const sessions = new Set<() => void>();
  function stream(req: IncomingMessage, res: ServerResponse, ffmpeg: string, url: string) {
    if (sessions.size >= maximumLiveCameraStreams) throw new HttpBoundaryError(429, '同时播放的监控已达上限，请稍后重试');
    const child = start(ffmpeg, url);
    let stopped = false;
    let lastData = Date.now();
    const stop = (error?: HttpBoundaryError) => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      sessions.delete(cancel);
      child.stdout.unpipe(res);
      child.stdout.destroy();
      child.kill();
      if (error && !res.headersSent && !res.destroyed) privateJson(res, error.status, { error: error.message });
      else if (!res.writableEnded && !res.destroyed) res.end();
    };
    const cancel = () => stop();
    sessions.add(cancel);
    const timer = setInterval(() => {
      try {
        requireViewer(req);
        if (Date.now() - lastData > 15_000) throw new HttpBoundaryError(504, '监控画面超时，请检查摄像头连接');
      } catch (error) { stop(error as HttpBoundaryError); }
    }, 1000).unref();
    res.once('close', cancel);
    res.once('error', cancel);
    child.once('error', () => stop(new HttpBoundaryError(502, '本机取流程序无法启动，请检查监控配置')));
    child.once('close', () => stop(new HttpBoundaryError(502, '摄像头连接中断，请检查网络和取流配置')));
    child.stdout.on('error', () => stop(new HttpBoundaryError(502, '监控画面传输失败')));
    // A normal pipe propagates backpressure. Never buffer a slow client's frames in JavaScript.
    child.stdout.once('readable', () => {
      if (stopped || child.stdout.readableLength === 0) return;
      try { requireViewer(req); } catch (error) { stop(error as HttpBoundaryError); return; }
      res.writeHead(200, {
        'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
        'Cache-Control': 'private, no-store', Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      child.stdout.on('data', () => { lastData = Date.now(); });
      child.stdout.pipe(res, { end: false });
    });
  }

  async function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/live-cameras' && !url.pathname.startsWith('/api/live-cameras/')) return next();
    try {
      assertSameOrigin(req);
      requireViewer(req);
      if (req.method !== 'GET') throw new HttpBoundaryError(405, '监控流只支持读取');
      if (url.search) throw new HttpBoundaryError(400, '监控请求包含未知参数');
      const id = /^\/api\/live-cameras\/([A-Za-z0-9_-]{1,64})\/stream$/.exec(url.pathname)?.[1];
      if (!id && url.pathname !== '/api/live-cameras') throw new HttpBoundaryError(404, '监控接口不存在');
      const sources = await load();
      if (res.destroyed) return;
      requireViewer(req);
      if (!id) return privateJson(res, 200, { cameras: sources.cameras.map(({ id, name }) => ({ id, name })) });
      const camera = sources.cameras.find(camera => camera.id === id);
      if (!camera) throw new HttpBoundaryError(404, '摄像头不存在');
      stream(req, res, sources.ffmpeg, camera.url);
    } catch (error) {
      privateJson(res, error instanceof HttpBoundaryError ? error.status : 503, { error: error instanceof HttpBoundaryError ? error.message : '本机监控服务暂不可用' });
    }
  }
  return { middleware, close: () => { for (const cancel of sessions) cancel(); } };
}

export function liveCamerasPlugin(): Plugin {
  const mount = (server: { middlewares: { use: (handler: ReturnType<typeof createLiveCameraMiddleware>['middleware']) => void }; httpServer?: { once: (event: string, listener: () => void) => unknown } | null }) => {
    const cameras = createLiveCameraMiddleware();
    server.middlewares.use(cameras.middleware);
    server.httpServer?.once('close', cameras.close);
  };
  return { name: 'site-live-cameras', configureServer: mount, configurePreviewServer: mount };
}
