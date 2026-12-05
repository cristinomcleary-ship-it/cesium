import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiveCameraMiddleware, type startLiveCameraProcess } from './liveCameras.ts';
import { loadLiveCameraSources } from './liveCameraSources.ts';
import { createManagementStore } from './managementStore.ts';

test('camera registry reads rotating stereo URLs and optional individual RTSP sources without copying them', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cesium-cameras-'));
  const path = join(directory, 'sources.local.json');
  try {
    assert.deepEqual((await loadLiveCameraSources(path)).cameras, []);
    const camera = { id: 'left', name: '左侧', stereoFile: 'rig.yaml', stereoKey: 'left_url' };
    const direct = { id: 'station', name: '站点', url: 'rtsp://fixture.invalid/live' };
    const save = (cameras: unknown[]) => writeFile(path, JSON.stringify({ cameras }));
    await save([camera, direct]);
    for (const version of ['first', 'second']) {
      await writeFile(join(directory, 'rig.yaml'), `camera:\n  left_url: "rtsp://fixture.invalid/${version}"\n  right_url: 'rtsp://fixture.invalid/right'\n`);
      assert.deepEqual((await loadLiveCameraSources(path)).cameras.map(({ url }) => url), ['rtsp://fixture.invalid/' + version, direct.url]);
    }
    for (const cameras of [[camera, camera], [{ ...direct, url: 'file:///fixture' }], [{ ...direct, url: 'rtsp://fixture.invalid/\ninjected' }], [{ ...camera, stereoKey: 'unsafe' }]]) {
      await save(cameras);
      await assert.rejects(loadLiveCameraSources(path), (e: Error) => e.message.includes('监控源配置') && !e.message.includes('fixture'));
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('live list and streaming respect media/session boundaries, return only public metadata and release the relay on disconnect', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cesium-camera-http-'));
  const store = createManagementStore({ dataDir: directory, libraryDataDir: directory });
  let relay: ReturnType<typeof startLiveCameraProcess> | undefined;
  let offline = false;
  const cameras = createLiveCameraMiddleware({
    load: async () => ({ ffmpeg: 'private-ffmpeg', cameras: [{ id: 'left', name: '左摄像头', url: 'rtsp://fixture.invalid/private' }] }),
    start: () => {
      const program = offline ? 'process.exit(1)' : 'setInterval(()=>process.stdout.write("--cesium-live\\r\\nContent-Length: 2\\r\\n\\r\\nxx\\r\\n"),30)';
      relay = spawn(process.execPath, ['-e', program], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      return relay;
    },
  });
  const server = createServer((req, res) => void store.accessMiddleware(req, res, () => void store.middleware(req, res, () => void cameras.middleware(req, res, () => { res.writeHead(404).end(); }))));
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + (server.address() as {port: number}).port;
  let cookie = '';
  const get = (path: string, headers?: Record<string, string>) => fetch(base + path, { headers: { cookie, ...headers } });
  const post = (path: string, payload: unknown) => fetch(base + path, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-Cesium-Library': '1' }, body: JSON.stringify(payload) });
  const camerasUrl = '/api/live-cameras';
  const stream = camerasUrl + '/left/stream';
  try {
    const list = await get(camerasUrl);
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { cameras: [{ id: 'left', name: '左摄像头' }] });
    assert.equal((await get(stream, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await get(stream + '?url=extra')).status, 400);
    assert.equal((await get(camerasUrl + '/unregistered/stream')).status, 404);
    assert.equal(relay, undefined);

    const controller = new AbortController();
    const streamed = await fetch(base + stream, { signal: controller.signal });
    assert.equal(streamed.status, 200);
    assert.match(streamed.headers.get('content-type') ?? '', /multipart\/x-mixed-replace; boundary=cesium-live/);
    assert.match(new TextDecoder().decode((await streamed.body!.getReader().read()).value), /Content-Length: 2/);
    const exited = once(relay!, 'close');
    controller.abort();
    await exited;
    assert.ok(relay!.killed);
    offline = true;
    const failed = await get(stream);
    assert.equal(failed.status, 502);
    assert.ok(!(await failed.text()).includes('fixture.invalid'));
    offline = false;

    const password = 'Local-fixture-only-2026';
    const member = (username: string, roles: string[], fields = {}) => post('/__management/commands', {
      projectId: 'safety:project', type: 'member.save', idempotencyKey: 'camera-' + username,
      payload: { username, displayName: username, password, roles, ...fields },
    });
    const ongoing = await get(stream);
    assert.equal(ongoing.status, 200);
    const revoked = once(relay!, 'close');
    const boot = await member('owner', ['owner']);
    assert.equal(boot.status, 200);
    await revoked;
    assert.ok(relay!.killed, 'an active local-owner stream stops after account bootstrap revokes anonymous access');
    await ongoing.body!.cancel();
    assert.equal((await get(stream)).status, 401);
    cookie = boot.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await member('viewer', ['viewer'], { resourceAccess: { media: false } })).status, 200);
    const login = await post('/__management/session', { username: 'viewer', password });
    cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await get(camerasUrl)).status, 403);
    assert.equal((await get(stream)).status, 403);
  } finally {
    cameras.close();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
