import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createManagementStore } from './managementStore.ts';
import { createUndergroundPipelines } from './undergroundPipelines.ts';
import { buildPipelinePlan } from '../src/undergroundPipelines/definition.ts';
import type { PipelineDraft } from '../src/undergroundPipelines/types.ts';

const projectId = 'safety:project', password = 'Synthetic-Pipeline-Only-2026';
function plan(id = 'pipe-1', revision = 1, createdAt?: string) {
  const draft: PipelineDraft = { name: 'Synthetic test pipe', diameterMm: 500, coverDepth: 2, color: '#00ccee',
    source: { fileName: 'synthetic.dxf', sha256: 'a'.repeat(64), parserVersion: 1, feature: { id: 'cad-1', layer: 'pipe', sourceType: 'LINE', closed: false, points: [{ x: 0, y: 0 }, { x: 20, y: 0 }] } },
    coordinates: { mode: 'local', referenceX: 0, referenceY: 0, longitude: 120, latitude: 30, rotation: 0, unit: 'm', axisOrder: 'eastNorth' },
    reference: { modelId: 'photo', modelName: 'Synthetic photo', longitude: 120, latitude: 30, height: 10, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], pickedAt: '2026-12-02T00:00:00.000Z' } };
  return buildPipelinePlan(draft, { id, projectId, revision, createdAt });
}
async function fixture(replaceFile?: (temporary: string, destination: string) => Promise<void>, attachAuthentication = true) {
  const root = await mkdtemp(join(tmpdir(), 'cesium-pipeline-test-'));
  const management = createManagementStore({ dataDir: root, libraryDataDir: root });
  const pipelines = createUndergroundPipelines({ storageRoot: root, replaceFile });
  let requestObserved: (() => void) | undefined;
  const end = (res: import('node:http').ServerResponse) => { res.statusCode = 404; res.end(); };
  const server = createServer((req, res) => {
    if (!attachAuthentication) { void pipelines.middleware(req, res, () => end(res)); return; }
    void management.accessMiddleware(req, res, () => void management.middleware(req, res, () => void pipelines.middleware(req, res, () => end(res))));
    if (req.url === '/__underground-pipelines' && req.method === 'POST') { requestObserved?.(); requestObserved = undefined; }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; let cookie = '', sequence = 0;
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Cesium-Library': '1', cookie, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() as Record<string, any>, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const command = (payload: Record<string, unknown>, id?: string, expectedRevision?: number) => call('/__management/commands', { projectId, type: 'member.save', idempotencyKey: `pipeline-${++sequence}`, payload, ...(id ? { id, expectedRevision } : {}) });
  return { root, pipelines, call, command, base, currentCookie: () => cookie,
    observeRequest: () => new Promise<void>(done => { requestObserved = done; }),
    async bootstrap() { const result = await command({ username: 'owner', displayName: 'Owner', password, roles: ['owner'] }); assert.equal(result.status, 200); cookie = result.cookie!; },
    async login(username: string) { const result = await call('/__management/session', { username, password, projectId }); assert.equal(result.status, 200); cookie = result.cookie!; },
    anonymous() { cookie = ''; },
    async close() { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); management.close(); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'cesium-pipeline-test-')); await rm(root, { recursive: true, force: true }); },
  };
}
const listPath = '/__underground-pipelines?projectId=safety%3Aproject';
const save = (p = plan(), expectedRevision = p.revision - 1) => ({ operation: 'upsert', projectId, expectedRevision, plan: p });

test('HTTP saves restore complete geometry; concurrent revisions serialize and stale writes/deletes preserve the current record', async () => {
  const f = await fixture();
  try {
    const first = plan(); assert.equal((await f.call('/__underground-pipelines', save(first))).status, 200);
    assert.deepEqual((await f.call(listPath)).data.plans[0].path, first.path);
    const second = plan('pipe-1', 2, first.createdAt);
    const results = await Promise.all([f.call('/__underground-pipelines', save(second)), f.call('/__underground-pipelines', save(second))]);
    assert.deepEqual(results.map(x => x.status).sort(), [200, 409]); assert.equal(results.find(x => x.status === 409)!.data.current.revision, 2);
    assert.equal((await f.call('/__underground-pipelines', { operation: 'delete', projectId, id: first.id, expectedRevision: 1 })).status, 409);
    assert.equal((await f.call(listPath)).data.plans[0].revision, 2);
    assert.equal((await f.call('/__underground-pipelines', { operation: 'delete', projectId, id: first.id, expectedRevision: 2 })).status, 200);
    assert.deepEqual((await f.call(listPath)).data.plans, []);
  } finally { await f.close(); }
});
test('permission revocation while an authenticated body is still arriving prevents commit', { timeout: 15000 }, async () => {
  const f = await fixture();
  try {
    await f.bootstrap();
    const member = { username: 'editor', displayName: 'Editor', password, roles: ['resource'], resourceAccess: { models: true, files: true, media: false } };
    const created = await f.command(member); assert.equal(created.status, 200);
    const account = created.data.members.find((item: { username: string }) => item.username === 'editor');
    await f.login('editor');
    const body = JSON.stringify(save()), observed = f.observeRequest(); let request!: ReturnType<typeof httpRequest>;
    const response = new Promise<number>((done, reject) => {
      request = httpRequest(f.base + '/__underground-pipelines', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Cesium-Library': '1', Cookie: f.currentCookie() } }, res => { res.resume(); res.on('end', () => done(res.statusCode!)); });
      request.on('error', reject); request.write(body.slice(0, -1));
    }).catch((error: Error) => error);
    await observed; await f.login('owner');
    const revoked = await f.command({ username: member.username, displayName: member.displayName, roles: member.roles, resourceAccess: { models: false, files: true, media: false } }, account.id, account.revision);
    assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
    request.end(body.slice(-1)); assert.equal(await response, 403);
    assert.deepEqual((await f.call(listPath)).data.plans, []);
    await assert.rejects(readFile(f.pipelines.file), { code: 'ENOENT' });
  } finally { await f.close(); }
});
test('server-managed sessions enforce models plus files read, resource write, and reject missing auth even with forged headers/body', async () => {
  const f = await fixture();
  try {
    await f.bootstrap();
    for (const [username, roles, models, files] of [['reader', ['viewer'], true, true], ['editor', ['resource'], true, true], ['models-only', ['resource'], true, false], ['files-only', ['resource'], false, true]] as const) {
      assert.equal((await f.command({ username, displayName: username, password, roles, resourceAccess: { models, files, media: false } })).status, 200);
    }
    assert.equal((await f.command({ username: 'task-scoped', displayName: 'Task-scoped', password, roles: ['resource'], resourceAccess: { models: true, files: true, media: false }, taskIds: [] })).status, 200);
    await f.login('reader'); assert.equal((await f.call(listPath)).status, 200); assert.equal((await f.call('/__underground-pipelines', save())).status, 403);
    await f.login('editor'); assert.equal((await f.call('/__underground-pipelines', save())).status, 200);
    for (const user of ['models-only', 'files-only', 'task-scoped']) { await f.login(user); assert.equal((await f.call(listPath)).status, 403); assert.equal((await f.call('/__underground-pipelines', save())).status, 403); }
    f.anonymous(); const forged = { 'x-user-id': 'owner', 'x-role': 'owner', 'x-management-permissions': 'models,files,resource' };
    assert.equal((await f.call(listPath, undefined, forged)).status, 401);
    assert.equal((await f.call('/__underground-pipelines', { ...save(), actorId: 'owner' }, forged)).status, 401);
  } finally { await f.close(); }
  const detached = await fixture(undefined, false);
  try { assert.equal((await detached.call(listPath)).status, 401); assert.equal((await detached.call('/__underground-pipelines', save())).status, 401); } finally { await detached.close(); }
});
test('wrong projects, extra identity fields, cross-origin writes, missing marker and path/geometry tampering are rejected', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('/__underground-pipelines?projectId=other')).status, 403);
    assert.equal((await f.call('/__underground-pipelines', { ...save(), projectId: '../other' })).status, 403);
    assert.equal((await f.call('/__underground-pipelines', { ...save(), actorId: 'owner' })).status, 400);
    assert.equal((await f.call('/__underground-pipelines', save(), { Origin: 'https://untrusted.invalid' })).status, 403);
    assert.equal((await f.call('/__underground-pipelines', save(), { 'X-Cesium-Library': '' })).status, 403);
    const changed = plan(); changed.path[0].height = 100;
    assert.equal((await f.call('/__underground-pipelines', save(changed))).status, 400);
    assert.deepEqual((await f.call(listPath)).data.plans, []);
  } finally { await f.close(); }
});
for (const corrupt of ['{broken', JSON.stringify({ version: 2, projectId, plans: [] })]) test(`corrupt/future document is never overwritten: ${corrupt.slice(0, 12)}`, async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('/__underground-pipelines', save())).status, 200);
    await writeFile(f.pipelines.file, corrupt);
    assert.equal((await f.call(listPath)).status, 422);
    assert.equal((await f.call('/__underground-pipelines', save(plan('another')))).status, 422);
    assert.equal(await readFile(f.pipelines.file, 'utf8'), corrupt);
  } finally { await f.close(); }
});
test('failed atomic replace retains previous bytes and removes temporary work files', async () => {
  let fail = false;
  const f = await fixture(async (temporary, target) => { if (fail) throw new Error('Synthetic replace failure'); const { rename } = await import('node:fs/promises'); await rename(temporary, target); });
  try {
    const first = plan(); assert.equal((await f.call('/__underground-pipelines', save(first))).status, 200);
    const before = await readFile(f.pipelines.file, 'utf8'); fail = true;
    assert.equal((await f.call('/__underground-pipelines', save(plan('pipe-1', 2, first.createdAt)))).status, 500);
    assert.equal(await readFile(f.pipelines.file, 'utf8'), before); assert.deepEqual(await readdir(f.pipelines.root), ['safety-project.json']);
  } finally { await f.close(); }
});
