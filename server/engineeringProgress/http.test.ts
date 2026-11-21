import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createManagementStore } from '../managementStore.ts';
import { progressFixture } from './fixture.ts';
import { canonical, digest } from './domain.ts';
import { MANAGEMENT_COLLECTIONS } from '../../src/managementTypes.ts';
const api = '/__management/engineering-progress';
function legacyState(file: string) {
 const db = new DatabaseSync(file, { readOnly: true }); db.exec('PRAGMA query_only=ON');
 try { const tables = (db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string; sql: string }[]); return { version: db.prepare('PRAGMA user_version').get(), schema: digest(canonical(tables)), rows: tables.map(t => ({ table: t.name, hash: digest(canonical(db.prepare('SELECT * FROM "' + t.name.replaceAll('"', '""') + '"').all())) })) }; } finally { db.close(); }
}
test('real management HTTP delegates after authority and leaves all legacy tables and original library unchanged', async t => {
 const f = await progressFixture(t); const management = createManagementStore({ dataDir: f.data, libraryDataDir: f.data, now: f.now, engineeringProgress: { assets: { directory: f.assets, expectedHashes: f.expectedHashes }, snapshotIntervalMs: 0 } });
 const server = createServer((req, res) => { void management.middleware(req, res, () => { res.statusCode = 404; res.end(); }); });
 await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
 const call = async (route: string, body?: unknown, extra: Record<string, string> = {}, method = body === undefined ? 'GET' : 'POST') => { const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'x-cesium-library': '1', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: response.status, value: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] }; };
 try {
  const initial = await call(api + '/scopes'); assert.equal(initial.status, 200); assert.equal(initial.value.available, true); assert.equal(initial.value.initialized, false); assert.equal(initial.value.capabilities.write, true); assert.equal(existsSync(f.store.databasePath), false);
  const original = legacyState(join(f.data, 'management.sqlite')), metadata = readFileSync(join(f.data, 'records/unit-a/record.json')), model = digest(readFileSync(join(f.data, 'records/unit-a/data/model.glb')));
  const registered = await call(api + '/scopes/register', { projectId: 'safety:project', libraryRecordId: 'unit-a', assetFingerprint: f.bundle.fingerprint, idempotencyKey: 'register' }); assert.equal(registered.status, 200, JSON.stringify(registered.value)); const scope = registered.value.scope;
  const write = { projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, idempotencyKey: 'set', type: 'componentProgress.set', expectedScopeRevision: 1, selector: { kind: 'all' }, status: 'completed' };
  assert.equal((await call(api + '/commands', write, { 'x-cesium-library': '' })).status, 403);
  assert.equal((await call(api + '/commands', write, { origin: 'https://untrusted.invalid' })).status, 403);
  assert.equal((await call(api + '/commands?projectId=other-project', write)).status, 404);
  assert.equal((await call(api + '/commands', { ...write, projectId: 'other-project' })).status, 403);
  assert.equal((await call(api + '/commands', { ...write, extraField: true })).status, 400);
  const updated = await call(api + '/commands', write); assert.equal(updated.status, 200, JSON.stringify(updated.value)); assert.equal(updated.value.changedCount, 4);
  assert.deepEqual((await call(api + '/commands', write)).value, updated.value);
  assert.equal((await call(api + '/state?scopeId=' + scope.scopeId)).value.counts.completed, 4);
  assert.equal((await call(api + '/scopes/' + scope.scopeId + '/catalog')).value.components.length, 4);
  assert.equal((await call(api + '/history?scopeId=' + scope.scopeId + '&limit=1001')).status, 400);
  assert.equal((await call(api + '/history?scopeId=' + scope.scopeId + '&limit=1')).value.events.length, 1);
  f.time('2026-11-03T00:00:00.000Z'); f.store.runSnapshotJobs();
  const history = await call(api + '/snapshots?view=original'); assert.equal(history.value.snapshots.length, 2); const snapshot = await call(api + '/snapshots/' + history.value.snapshots[0].snapshotId); assert.equal(snapshot.value.memberCount, 4);
  assert.equal((await call(api + '/snapshots/' + snapshot.value.snapshotId, {}, {}, 'POST')).status, 404);
  f.time('2026-11-04T00:00:00.000Z'); f.failSnapshots(); assert.equal(f.store.runSnapshotJobs().failed, 1); f.failSnapshots(false);
  const retryRequest = { projectId: 'safety:project', idempotencyKey: 'retry-http', reason: 'Resolved synthetic snapshot fault' };
  assert.equal((await call(api + '/snapshot-jobs')).value.jobs.filter((job: { state: string }) => job.state === 'pending').length, 1);
  assert.equal((await call(api + '/snapshot-jobs/retry', retryRequest, { 'x-cesium-library': '' })).status, 403);
  const retried = await call(api + '/snapshot-jobs/retry', retryRequest); assert.equal(retried.status, 200); assert.equal(retried.value.retried, 1); assert.equal(typeof retried.value.operationId, 'string');
  assert.deepEqual((await call(api + '/snapshot-jobs/retry', retryRequest)).value, retried.value);
  assert.equal(f.store.runSnapshotJobs().processed, 1); assert.equal((await call(api + '/snapshot-jobs')).value.jobs.every((job: { state: string }) => job.state === 'complete'), true);
  assert.deepEqual(legacyState(join(f.data, 'management.sqlite')), original); assert.deepEqual(readFileSync(join(f.data, 'records/unit-a/record.json')), metadata); assert.equal(digest(readFileSync(join(f.data, 'records/unit-a/data/model.glb'))), model);
  const legacy = management.load('safety:project', management.localActor()); assert.deepEqual(Object.keys(legacy.collections).sort(), [...MANAGEMENT_COLLECTIONS].sort()); assert.equal(legacy.schemaVersion, 1);
 } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); management.close(); }
});
test('real HTTP sessions enforce viewer/write separation, deny task scope, and reject old cookies after logout', async t => {
 const f = await progressFixture(t); const management = createManagementStore({ dataDir: f.data, libraryDataDir: f.data, now: f.now, engineeringProgress: { assets: { directory: f.assets, expectedHashes: f.expectedHashes }, snapshotIntervalMs: 0 } });
 const server = createServer((req, res) => { void management.middleware(req, res, () => { res.statusCode = 404; res.end(); }); }); await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
 const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port; let cookie = '', sequence = 0;
 const call = async (route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => { const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'x-cesium-library': '1', cookie, 'x-role': 'owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); const value = await response.json(); const next = response.headers.get('set-cookie')?.split(';')[0]; return { status: response.status, value, cookie: next }; };
 const command = (payload: unknown) => call('/__management/commands', { type: 'member.save', projectId: 'safety:project', idempotencyKey: 'member-' + (++sequence), payload });
 const password = 'Synthetic-Progress-Test-2026';
 try {
  const boot = await command({ username: 'owner', displayName: 'Owner', password, roles: ['owner'] }); assert.equal(boot.status, 200); cookie = boot.cookie!;
  const registered = await call(api + '/scopes/register', { projectId: 'safety:project', libraryRecordId: 'unit-a', assetFingerprint: f.bundle.fingerprint, idempotencyKey: 'register' }); assert.equal(registered.status, 200); const scope = registered.value.scope;
  for (const [username, models, taskIds] of [['reader', true, undefined], ['no-models', false, undefined], ['scoped', true, []]] as const) assert.equal((await command({ username, displayName: username, password, roles: ['viewer'], resourceAccess: { models, files: false, media: false }, ...(taskIds ? { taskIds } : {}) })).status, 200);
  cookie = ''; assert.equal((await call(api + '/scopes')).status, 401);
  const login = await call('/__management/session', { username: 'reader', password }); cookie = login.cookie!;
  const list = await call(api + '/scopes'); assert.equal(list.status, 200); assert.equal(list.value.capabilities.read, true); assert.equal(list.value.capabilities.write, false); assert.equal(list.value.capabilities.correct, false);
  assert.equal((await call(api + '/commands', { projectId: 'safety:project', scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, idempotencyKey: 'forged-owner', expectedScopeRevision: 1, type: 'componentProgress.set', selector: { kind: 'all' }, status: 'completed' })).status, 403);
  assert.equal((await call(api + '/snapshot-jobs/retry', { projectId: 'safety:project', idempotencyKey: 'viewer-retry', reason: 'Forged administrator retry' })).status, 403);
  assert.equal((await call(api + '/state?scopeId=' + scope.scopeId)).status, 200);
  await call('/__management/session', undefined, 'DELETE'); assert.equal((await call(api + '/state?scopeId=' + scope.scopeId)).status, 401);
  for (const username of ['no-models', 'scoped']) { cookie = (await call('/__management/session', { username, password })).cookie!; assert.equal((await call(api + '/scopes')).status, 403); }
 } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); management.close(); }
});