import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createManagementStore } from '../managementStore.ts';
import { createManagementReadViews } from './readViews.ts';
import type { Actor } from './domain.ts';

const owner: Actor = { id: 'owner', displayName: 'Owner', authMode: 'local-account', roles: ['owner'], permissions: ['read', 'models'] };

test('stable reads reuse a view only within its permission scope and never reuse a transaction or external revision', t => {
  const folder = mkdtempSync(join(tmpdir(), 'cesium-read-views-'));
  const filename = join(folder, 'read.sqlite');
  const writer = new DatabaseSync(filename), other = new DatabaseSync(filename);
  t.after(() => { writer.close(); other.close(); rmSync(folder, { recursive: true, force: true }); });
  writer.exec('CREATE TABLE ledger (n INTEGER); INSERT INTO ledger VALUES(1)');
  const view = createManagementReadViews(writer);
  let calls = 0;
  const current = (actor = owner, projectId = 'p') => view(projectId, actor, 'machinery', () => {
    calls++;
    return writer.prepare('SELECT n FROM ledger').get()!.n;
  });
  for (let i = 0; i < 30; i++) assert.equal(current(), 1);
  assert.equal(calls, 1);
  writer.exec('BEGIN IMMEDIATE; UPDATE ledger SET n=2');
  assert.equal(current(), 2);
  writer.exec('ROLLBACK');
  assert.equal(current(), 1);
  writer.exec('UPDATE ledger SET n=3');
  assert.equal(current(), 3);
  other.exec('UPDATE ledger SET n=4');
  assert.equal(current(), 4);
  const prior = calls;
  current({ ...owner, permissions:['read'] });
  current({ ...owner, taskIds:[] });
  current({ ...owner, id:'other' });
  current({ ...owner, id:'other' }, 'another-project');
  assert.equal(calls, prior + 4);
});

test('management snapshots detach nested values, apply current privileges and decode only changed record text', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'cesium-read-snapshot-'));
  const store = createManagementStore({ dataDir: folder, libraryDataDir: folder });
  const writer = new DatabaseSync(join(folder, 'management.sqlite'));
  t.after(() => { writer.close(); store.close(); rmSync(folder, { recursive: true, force: true }); });
  const projectId = 'safety:project', actor = store.localActor();
  const insert = writer.prepare("INSERT INTO records VALUES (?, 'resources', ?, 1, ?)");
  const record = (n: number, name = 'machine') => JSON.stringify({ syntheticViewProbe:true,
    id: 'r' + n, projectId, revision:1, name, status:'ready', kind:'equipment', machinery:{ angle:n } });
  writer.exec('BEGIN');
  for (let i=0;i<100;i++) insert.run(projectId, 'r' + i, record(i));
  writer.exec('COMMIT');
  const parse = JSON.parse;
  let decodes = 0;
  t.mock.method(JSON, 'parse', (data: string, reviver?: Parameters<typeof parse>[1]) => {
    if (typeof data==='string' && data.startsWith('{"syntheticViewProbe":')) decodes++;
    return parse(data,reviver);
  });
  const first = store.load(projectId, actor);
  assert.equal(first.collections.resources.length,100);
  assert.equal(decodes,100);
  (first.collections.resources[0].machinery as { angle:number }).angle = 999;
  first.session.permissions.length = 0;
  first.collections.resources.splice(1);
  const next = store.load(projectId, actor);
  assert.equal(next.collections.resources.length,100);
  assert.equal((next.collections.resources[0].machinery as { angle:number }).angle,0);
  assert.ok(next.session.permissions.includes('read'));
  assert.equal(decodes,100);
  writer.prepare("UPDATE records SET data=? WHERE id='r0'").run(record(0, 'external'));
  assert.equal(store.load(projectId,actor).collections.resources[0].name,'external');
  assert.equal(decodes,101);
  const response = await store.command({projectId,type:'wbs.create',id:'test-wbs',idempotencyKey:'test-snapshot-command',payload:{name:'package'}},actor);
  assert.equal(decodes,101);
  response.collections.resources[0].name='changed externally';
  assert.equal(store.load(projectId,actor).collections.resources[0].name,'external');
  const limited = store.load(projectId,{ ...actor, permissions:['read'] });
  assert.equal(limited.collections.resources[0].machinery,undefined);
  assert.equal(store.load(projectId,{...actor, taskIds:[]}).collections.resources.length,0);
});
