import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { createLiveCameraPoses } from './liveCameraPoses.ts';
import { createManagementStore } from './managementStore.ts';

const path = '/api/live-camera-poses';
const projectId = 'safety:project';
const pose = { longitude: 110, latitude: 35, height: 180, heading: 12, pitch: -15, roll: 0, fov: 60, distance: 10 };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cesium-live-camera-poses-'));
  const store = createManagementStore({ dataDir: root, libraryDataDir: root });
  const cameras = new Set(['one', 'two', '__proto__']);
  const api = createLiveCameraPoses(root, id => cameras.has(id));
  const server = createServer((req, res) => {
    void store.accessMiddleware(req, res, () => void store.middleware(req, res, () => void api.middleware(req, res, () => {
      res.statusCode = 404; res.end();
    })));
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let cookie = '';
  const call = async (url: string, method = 'GET', body?: unknown, headers: Record<string,string> = {}) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Cesium-Library': '1', cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
  };
  const password = 'Synthetic-Camera-Fixture-Only';
  const member = async (name: string, roles: string[], media: boolean, taskIds?: string[]) => {
    const result = await call('/__management/commands', 'POST', { projectId, idempotencyKey: 'fixture-' + name, type: 'member.save',
      payload: { username: name, displayName: name, roles, password, ...(roles.includes('owner') ? {} : { resourceAccess: { models: false, files: false, media } }), taskIds } });
    assert.equal(result.status, 200);
    if (result.cookie) cookie = result.cookie;
  };
  return { api, cameras, call, member,
    put: (id: string, body: unknown = pose, headers?: Record<string,string>) => call(path + '/' + id, 'PUT', body, headers),
    async login(name: string) { const result = await call('/__management/session', 'POST', { username: name, password, projectId }); assert.equal(result.status, 200); cookie = result.cookie; },
    logout() { cookie = ''; },
    async close() {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      store.close();
      assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'cesium-live-camera-poses-'));
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('independent camera poses survive parallel saves, reload, camera removal and stale browser drafts', async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await f.call(path)).data, { poses: {}, revisions: {} });
    const results = await Promise.all([f.put('one'), f.put('two', { ...pose, heading: 145 })]);
    assert.deepEqual(results.map(r => r.status), [200, 200]);
    const all = (await f.call(path)).data;
    assert.equal(all.poses.one.heading, 12);
    assert.equal(all.poses.two.heading, 145);
    const revision = all.revisions.one;
    assert.equal((await f.put('one', { ...pose, distance: 50 }, { 'If-Match': `"${revision}"` })).status, 200);
    assert.equal((await f.put('one', pose, { 'If-Match': `"${revision}"` })).status, 412);
    assert.equal((await f.put('one', pose, { 'If-None-Match': '*' })).status, 412);
    assert.equal((await f.put('__proto__')).status, 200);
    f.cameras.delete('two');
    const visible = (await f.call(path)).data.poses;
    assert.ok(Object.hasOwn(visible, '__proto__'));
    assert.equal(visible.one.distance, 50);
    assert.equal(visible.two, undefined);
    assert.equal((await f.put('two')).status, 404);
    f.cameras.add('two');
    assert.equal((await f.call(path)).data.poses.two.heading, 145);
  } finally { await f.close(); }
});

test('invalid payloads, wrong project, cross-site requests and damaged stores preserve the original pose', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.put('one')).status, 200);
    const original = await readFile(f.api.file);
    for (const body of [{ ...pose, longitude: 181 }, { ...pose, fov: 0 }, { ...pose, distance: null }, { ...pose, height: '100' }, { ...pose, other: 1 }]) {
      assert.equal((await f.put('one', body)).status, 400);
    }
    assert.equal((await f.put('one', pose, { Origin: 'https://example.invalid' })).status, 403);
    assert.equal((await f.put('one', pose, { 'X-Cesium-Library': '' })).status, 403);
    assert.equal((await f.call(path + '/one?projectId=wrong', 'PUT', pose)).status, 403);
    assert.deepEqual(await readFile(f.api.file), original);
    await writeFile(f.api.file, 'bad fixture');
    assert.equal((await f.put('one')).status, 422);
    assert.equal((await f.call(path)).status, 422);
    assert.equal(await readFile(f.api.file, 'utf8'), 'bad fixture');
  } finally { await f.close(); }
});

test('project media readers may view poses and project resource editors with media access may save', async () => {
  const f = await fixture();
  try {
    await f.member('owner', ['owner'], true);
    await f.member('reader', ['viewer'], true);
    await f.member('editor', ['resource'], true);
    await f.member('no-media', ['resource'], false);
    await f.member('scoped', ['resource'], true, []);
    await f.login('editor');
    assert.equal((await f.put('one')).status, 200);
    await f.login('reader');
    assert.equal((await f.call(path)).data.poses.one.heading, pose.heading);
    assert.equal((await f.put('one')).status, 403);
    for (const user of ['no-media', 'scoped']) {
      await f.login(user);
      assert.equal((await f.call(path)).status, 403);
      assert.equal((await f.put('one')).status, 403);
    }
    f.logout();
    assert.equal((await f.call(path)).status, 401);
    assert.equal((await f.put('one', pose, { 'x-role': 'owner' })).status, 401);
  } finally { await f.close(); }
});
