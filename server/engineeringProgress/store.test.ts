import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { progressFixture } from './fixture.ts';
import { businessDate, dayEnd, dayStart, digest } from './domain.ts';
import { rolePermissions } from '../management/domain.ts';
import type { EngineeringProgressScope, HologramResource, HologramDisplayConfig, DimensionAnnotation } from '../../src/constructionProgress/types.ts';
function command(scope: EngineeringProgressScope, extra = {}) { return { projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, idempotencyKey: 'set-one', type: 'componentProgress.set', expectedScopeRevision: scope.scopeRevision, selector: { kind: 'components', ids: ['c0'] }, status: 'inProgress', ...extra }; }
const code = (expected: string) => (error: unknown) => !!error && (error as { code?: string }).code === expected;
test('GET has no initialization; unit binding registers full catalog; same SHA never implicitly shares an entity', async t => {
 const f = await progressFixture(t); assert.equal(f.store.scopes(f.access).available, true); assert.equal(f.store.scopes(f.access).initialized, false); assert.equal(existsSync(f.store.databasePath), false);
 const a = await f.register(); assert.equal(a.scope.componentCount, 4); assert.equal(a.binding.unitId, 'A'); assert.equal(f.store.state(f.access, a.scope.scopeId).counts.pending, 4);
 const other = await f.register('same-asset-other-entity'); assert.notEqual(other.scope.scopeId, a.scope.scopeId);
 const linked = await f.register('unit-b', { scopeId: a.scope.scopeId, expectedScopeRevision: 1 }); assert.equal(linked.scope.scopeId, a.scope.scopeId); assert.equal(linked.binding.unitId, 'B');
 const reopened = f.open(); assert.equal(reopened.scopes(f.access).scopes.length, 2); assert.equal(reopened.scopes(f.access, 'unit-b').scopes[0].scopeId, a.scope.scopeId);
});
test('three-state writes are atomic, deterministic on retry, isolated across entities, and reject all invalid members', async t => {
 const f = await progressFixture(t), { scope } = await f.register(), other = await f.register('same-asset-other-entity');
 const request = command(scope, { selector: { kind: 'all' } }); const result = await f.store.set(f.access, request);
 assert.equal(result.changedCount, 4); assert.equal(result.scopeRevision, 2); assert.equal(result.state.counts.inProgress, 4);
 assert.deepEqual(await f.store.set(f.access, request), result); assert.equal(f.store.history(f.access, { scopeId: scope.scopeId }).events.length, 4);
 await assert.rejects(f.store.set(f.access, { ...request, status: 'completed' }), code('PROGRESS_IDEMPOTENCY_CONFLICT'));
 await assert.rejects(f.store.set(f.access, { ...request, idempotencyKey: 'stale' }), code('PROGRESS_CONFLICT'));
 await assert.rejects(f.store.set(f.access, command(result.state.scope, { idempotencyKey: 'invalid', selector: { kind: 'components', ids: ['c0', 'reference', 'unknown'] }, status: 'completed' })), code('PROGRESS_MEMBER'));
 assert.equal(f.store.state(f.access, scope.scopeId).counts.completed, 0); assert.equal(f.store.state(f.access, other.scope.scopeId).counts.pending, 4);
 const noop = await f.store.set(f.access, command(result.state.scope, { idempotencyKey: 'noop', selector: { kind: 'all' } })); assert.equal(noop.noOp, true); assert.equal(noop.scopeRevision, 2);
});
test('fault before commit leaves state/event/receipt/audit unchanged; retry commits once', async t => {
 const f = await progressFixture(t), { scope } = await f.register(), request = command(scope, { selector: { kind: 'all' } });
 f.fail(); await assert.rejects(f.store.set(f.access, request), /synthetic transaction fault/); f.fail(false);
 assert.equal(f.store.state(f.access, scope.scopeId).counts.pending, 4); assert.equal(f.store.history(f.access, { scopeId: scope.scopeId }).events.length, 0);
 assert.equal((await f.store.set(f.access, request)).changedCount, 4);
 const reopened = f.open(); assert.equal(reopened.state(f.access, scope.scopeId).counts.inProgress, 4); assert.deepEqual(await reopened.set(f.access, request), await f.store.set(f.access, request));
});
test('competing writes allow only one scope revision and component locks are checked', async t => {
 const f = await progressFixture(t), { scope } = await f.register();
 const results = await Promise.allSettled([f.store.set(f.access, command(scope)), f.store.set(f.access, command(scope, { idempotencyKey: 'other', status: 'completed' }))]);
 assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
 const current = f.store.state(f.access, scope.scopeId); await assert.rejects(f.store.set(f.access, command(current.scope, { idempotencyKey: 'component-stale', expectedComponentRevisions: { c0: 0 }, status: 'completed' })), code('PROGRESS_CONFLICT'));
});
test('authority is checked again after asynchronous model validation and before an idempotent replay', async t => {
 const f = await progressFixture(t), { scope } = await f.register(), request = command(scope); await f.store.set(f.access, request);
 f.actor({ id: 'viewer', displayName: 'Viewer', roles: ['viewer'], permissions: [...rolePermissions.viewer], authMode: 'local-account' });
 await assert.rejects(f.store.set(f.access, request), code('FORBIDDEN'));
 assert.throws(() => f.store.state({ ...f.access, projectId: 'elsewhere', project: () => ({ id: 'elsewhere', timezone: 'Asia/Shanghai' } as ReturnType<typeof f.access.project>) }, scope.scopeId), code('PROGRESS_SCOPE_NOT_FOUND'));
 f.actor({ id: 'worker', displayName: 'Scoped worker', roles: ['worker'], permissions: [...rolePermissions.worker], authMode: 'local-account', taskIds: [] }); assert.throws(() => f.store.state(f.access, scope.scopeId), code('PROGRESS_TASK_SCOPE'));
 f.actor({ id: 'owner', displayName: 'Owner', roles: ['owner'], permissions: [...rolePermissions.owner], authMode: 'local-account' });
 const original = f.registry.library; f.registry.library = async (...args) => { const value = await original(...args); f.revoke(); return value; };
 await assert.rejects(f.store.set(f.access, command(f.store.state(f.access, scope.scopeId).scope, { idempotencyKey: 'revoked', status: 'completed' })), /revoked/);
});
test('model registration checks actual committed library bytes, tombstones, project and expected fingerprint', async t => {
 const f = await progressFixture(t); await f.library('untrusted', Buffer.from('other model'));
 await assert.rejects(f.register('untrusted'), code('PROGRESS_LIBRARY_HASH'));
 await assert.rejects(f.register('unit-a', { assetFingerprint: 'a'.repeat(64) }), code('PROGRESS_MODEL_VERSION'));
 await mkdir(join(f.data, 'deleted')); await writeFile(join(f.data, 'deleted/unit-a.json'), '{}'); await assert.rejects(f.register(), code('PROGRESS_LIBRARY_DELETED'));
 await assert.rejects(f.registry.library('other-project', 'unit-b'), code('PROGRESS_LIBRARY_PROJECT'));
 const before = readFileSync(join(f.assets, 'models/Jiashan.glb')); await writeFile(join(f.assets, 'models/Jiashan.glb'), Buffer.from('changed bundle')); await assert.rejects(f.registry.bundle(), code('PROGRESS_ASSET_HASH')); assert.notEqual(digest(before), digest(readFileSync(join(f.assets, 'models/Jiashan.glb'))));
});
test('local business boundaries include DST 23/25 hour days and Shanghai midnight', () => {
 assert.equal(businessDate('2026-11-01T16:00:00.000Z', 'Asia/Shanghai'), '2026-11-02');
 assert.equal(dayStart('2026-11-02', 'Asia/Shanghai'), '2026-11-01T16:00:00.000Z');
 assert.equal(Date.parse(dayEnd('2026-03-08', 'America/New_York')) - Date.parse(dayStart('2026-03-08', 'America/New_York')), 23 * 3600000);
 assert.equal(Date.parse(dayEnd('2026-11-01', 'America/New_York')) - Date.parse(dayStart('2026-11-01', 'America/New_York')), 25 * 3600000);
});
test('offline catch-up publishes complete project snapshots including untouched scopes and never overwrites originals', async t => {
 const f = await progressFixture(t), a = await f.register(), b = await f.register('same-asset-other-entity');
 await f.store.set(f.access, command(a.scope, { status: 'completed' })); assert.equal(f.store.runSnapshotJobs().processed, 0);
 f.time('2026-11-04T01:00:00.000Z'); const result = f.store.runSnapshotJobs(); assert.equal(result.processed, 3); assert.equal(result.failed, 0); assert.equal(f.store.runSnapshotJobs().processed, 0);
 const list = f.store.snapshots(f.access, undefined, 'original'); assert.equal(list.snapshots.length, 3);
 const first = f.store.snapshot(f.access, list.snapshots[0].snapshotId); assert.equal(first.mode, 'backfill'); assert.equal(first.memberCount, 8); assert.equal(first.scopes.find(s => s.scope.scopeId === b.scope.scopeId)!.counts.pending, 4);
 assert.equal(first.scopes.find(s => s.scope.scopeId === a.scope.scopeId)!.counts.completed, 1);
 const reopened = f.open(); assert.deepEqual(reopened.snapshot(f.access, first.snapshotId), first);
});
test('append-only correction preserves original knowledge, propagates until a later actual event and does not overwrite current', async t => {
 const f = await progressFixture(t), { scope } = await f.register();
 f.time('2026-11-02T01:00:00.000Z'); let current = (await f.store.set(f.access, command(scope, { status: 'completed' }))).state;
 f.time('2026-11-04T01:00:00.000Z'); f.store.runSnapshotJobs(); const original = f.store.snapshots(f.access, '2026-11-01', 'original').snapshots[0];
 const { type: _type, ...base } = command(current.scope, { idempotencyKey: 'correction', status: 'inProgress' });
 const corrected = await f.store.set(f.access, { ...base, effectiveDate: '2026-11-01', expectedSnapshotRevision: original.snapshotRevision, reason: '现场记录补正' }, true);
 assert.equal(corrected.state.components.find(s => s.componentId === 'c0')!.status, 'completed'); assert.equal(corrected.scopeRevision, 3);
 assert.equal(f.store.runSnapshotJobs().failed, 0);
 assert.equal(f.store.snapshot(f.access, original.snapshotId).scopes[0].components.find(s => s.componentId === 'c0')!.status, 'pending');
 const revised = f.store.snapshots(f.access, '2026-11-01', 'corrected').snapshots[0]; assert.equal(revised.view, 'corrected'); assert.equal(revised.snapshotRevision, 2);
 assert.equal(f.store.snapshot(f.access, revised.snapshotId).scopes[0].components.find(s => s.componentId === 'c0')!.status, 'inProgress');
 const later = f.store.snapshots(f.access, '2026-11-02').snapshots[0]; assert.equal(f.store.snapshot(f.access, later.snapshotId).scopes[0].components.find(s => s.componentId === 'c0')!.status, 'completed');
 assert.equal(f.store.history(f.access, { scopeId: scope.scopeId, businessDate: '2026-11-01' }).events[0].kind, 'correction');
});
test('unknown higher engineering schema leaves existing file intact and does not initialize the module', async t => {
 const f = await progressFixture(t); f.store.close(); const db = new DatabaseSync(f.store.databasePath); db.exec('PRAGMA user_version=99'); db.close();
 const before = digest(readFileSync(f.store.databasePath)); const reopened = f.open(); assert.throws(() => reopened.scopes(f.access), code('PROGRESS_SCHEMA_UNSUPPORTED')); assert.equal(digest(readFileSync(f.store.databasePath)), before);
});
test('hologram resource/config and automatic/design/manual annotations have independent revisions and audited restoration', async t => {
 const f = await progressFixture(t), { scope } = await f.register(); const context = { projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, expectedRevision: 0, reason: 'synthetic setup' };
 const resource = (await f.store.saveDocument(f.access, { ...context, idempotencyKey: 'resource', unitId: 'A' }, 'resource')).resource as HologramResource;
 const value = { mode: 'exploded', opacity: 0.5, wireframe: true, direction: [1, 0, 0], distance: 5, level: 'whole', visible: true, rotation: [0, 0, 0], scale: 1, step: 1, hiddenComponentIds: ['c0'] };
 const config = (await f.store.saveDocument(f.access, { ...context, idempotencyKey: 'config', resourceId: resource.resourceId, value }, 'config')).config as HologramDisplayConfig;
 assert.equal(config.revision, 1); assert.equal(f.store.document<HologramResource>(f.access, scope.scopeId, 'resource')[0].modelSha256, digest(f.unitA)); assert.equal((await f.store.resources(f.access, scope.scopeId)).availableUnits.length, 2);
 const annotationValue = { displayValue: 250, unit: 'cm', anchor: [1, 2, 3], offset: [0, 0, 1], leader: true, visible: true, automatic: { value: 2, unit: 'm', method: 'source-axis-aabb', geometryVersion: scope.modelRevision }, design: { value: 2.5, unit: 'm', source: 'synthetic drawing', verified: true } };
 const annotation = (await f.store.saveDocument(f.access, { ...context, idempotencyKey: 'annotation', componentId: 'c0', measurementKey: 'axisX', value: annotationValue }, 'annotation')).annotation as DimensionAnnotation;
 assert.equal(annotation.value.automatic!.value, 2); assert.equal(annotation.value.displayValue, 250);
 const reset = (await f.store.saveDocument(f.access, { ...context, idempotencyKey: 'reset', expectedRevision: 1, componentId: 'c0', measurementKey: 'axisX', value: { ...annotationValue, displayValue: null } }, 'annotation')).annotation as DimensionAnnotation;
 assert.equal(reset.value.displayValue, null); assert.equal(reset.value.design!.value, 2.5); assert.equal(f.store.audit(f.access, scope.scopeId).audit.length, 5);
 await assert.rejects(f.store.saveDocument(f.access, { ...context, idempotencyKey: 'wrong-config', resourceId: resource.resourceId, expectedRevision: 1, value: { ...value, hiddenComponentIds: ['c1'] } }, 'config'), code('HOLOGRAM_MEMBER'));
});
test('full-line batch of 25258 entities uses a selector and remains one transaction', async t => {
 const f = await progressFixture(t, 25258), { scope } = await f.register(), start = performance.now();
 const result = await f.store.set(f.access, command(scope, { selector: { kind: 'all' }, status: 'completed' }));
 assert.equal(result.changedCount, 25258); assert.equal(result.state.counts.completed, 25258); assert.equal(f.store.history(f.access, { scopeId: scope.scopeId, limit: 1000 }).events.length, 1000);
 t.diagnostic('Synthetic 25258-member transaction ms=' + Math.round(performance.now() - start));
});
test('snapshot failure never publishes half a project and persistent retry resumes after restart', async t => {
 const f = await progressFixture(t); await f.register(); await f.register('same-asset-other-entity'); f.time('2026-11-02T01:00:00.000Z');
 f.failSnapshots(); const failed = f.store.runSnapshotJobs(); assert.equal(failed.failed, 1); assert.equal(f.store.snapshots(f.access).snapshots.length, 0); assert.equal(f.store.jobs(f.access).jobs[0].attempts, 1);
 f.failSnapshots(false); f.time('2026-11-02T01:00:02.000Z'); const resumed = f.open(); assert.equal(resumed.runSnapshotJobs().processed, 1);
 const summary = resumed.snapshots(f.access).snapshots[0]; assert.equal(resumed.snapshot(f.access, summary.snapshotId).memberCount, 8); assert.equal(resumed.runSnapshotJobs().processed, 0);
});
test('correction changes current projection only without later actual event and repeated corrections append revisions', async t => {
 const f = await progressFixture(t), { scope } = await f.register(); f.time('2026-11-03T01:00:00.000Z'); f.store.runSnapshotJobs();
 const original = f.store.snapshots(f.access, '2026-11-01', 'original').snapshots[0];
 const correction = { projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, expectedScopeRevision: 1, idempotencyKey: 'historical-first', selector: { kind: 'components', ids: ['c0'] }, status: 'inProgress', effectiveDate: '2026-11-01', expectedSnapshotRevision: 1, reason: '后补现场记录' };
 const first = await f.store.set(f.access, correction, true); assert.equal(first.state.components[0].status, 'inProgress'); f.store.runSnapshotJobs();
 const second = await f.store.set(f.access, { ...correction, idempotencyKey: 'historical-second', status: 'completed', expectedScopeRevision: 2, expectedSnapshotRevision: 2 }, true); assert.equal(second.state.components[0].status, 'completed'); f.store.runSnapshotJobs();
 const latest = f.store.snapshots(f.access, '2026-11-01').snapshots[0]; assert.equal(latest.snapshotRevision, 3); assert.equal(f.store.snapshot(f.access, original.snapshotId).scopes[0].components[0].status, 'pending');
 assert.equal(f.store.history(f.access, { scopeId: scope.scopeId }).events[1].supersedes, f.store.history(f.access, { scopeId: scope.scopeId }).events[0].eventId);
 await assert.rejects(f.store.set(f.access, { ...correction, idempotencyKey: 'future', effectiveDate: '2026-11-03', expectedScopeRevision: 3, expectedSnapshotRevision: 3 }, true), code('PROGRESS_CORRECTION_DATE'));
});
test('scope directory count corruption blocks complete snapshot publication', async t => {
 const f = await progressFixture(t), { scope } = await f.register(); f.store.state(f.access, scope.scopeId);
 const db = new DatabaseSync(f.store.databasePath); db.prepare('UPDATE engineering_scopes SET data=? WHERE id=?').run(JSON.stringify({ ...scope, componentCount: 3 }), scope.scopeId); db.close();
 f.time('2026-11-02T01:00:00.000Z'); assert.equal(f.store.runSnapshotJobs().failed, 1); assert.equal(f.store.snapshots(f.access).snapshots.length, 0);
});
test('design confirmation changes need confirm but field edits preserve unchanged verified design', async t => {
 const f = await progressFixture(t), { scope } = await f.register();
 const request = { projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, idempotencyKey: 'confirmed-design', expectedRevision: 0, reason: '设计资料校核', componentId: 'c0', measurementKey: 'custom:note', value: { displayValue: 2, unit: 'm', anchor: [0, 0, 0], offset: [0, 0, 0], leader: true, visible: true, design: { value: 2, unit: 'm', source: '已校核资料', verified: true } } };
 await f.store.saveDocument(f.access, request, 'annotation');
 f.actor({ id: 'field-user', displayName: 'Field', roles: ['worker'], permissions: [...rolePermissions.worker], authMode: 'local-account' });
 const manual = await f.store.saveDocument(f.access, { ...request, idempotencyKey: 'manual-only', expectedRevision: 1, value: { ...request.value, displayValue: 2.2 } }, 'annotation'); assert.equal((manual.annotation as DimensionAnnotation).value.design!.verified, true);
 await assert.rejects(f.store.saveDocument(f.access, { ...request, expectedRevision: 2, idempotencyKey: 'design-change', value: { ...request.value, design: { ...request.value.design, value: 3 } } }, 'annotation'), code('FORBIDDEN'));
 await assert.rejects(f.store.saveDocument(f.access, { ...request, expectedRevision: 2, idempotencyKey: 'design-unconfirm', value: { ...request.value, design: { ...request.value.design, verified: false } } }, 'annotation'), code('FORBIDDEN'));
 const result = await f.store.saveDocument(f.access, { ...request, measurementKey: 'custom:new', idempotencyKey: 'unverified-design', value: { ...request.value, design: { ...request.value.design, verified: false } } }, 'annotation'); assert.equal((result.annotation as DimensionAnnotation).value.design!.verified, false);
});
test('queued writes revalidate the bound library model and reject an approved but different unit', async t => {
 const f = await progressFixture(t), { scope } = await f.register();
 const queuedAccess = { ...f.access, async serialize<T>(task: () => T | Promise<T>): Promise<T> { await f.library('unit-a', f.unitB); return f.access.serialize(task); } };
 await assert.rejects(f.store.set(queuedAccess, command(scope)), code('PROGRESS_MODEL_VERSION'));
 assert.equal(f.store.state(f.access, scope.scopeId).scope.scopeRevision, 1); assert.equal(f.store.history(f.access, { scopeId: scope.scopeId }).events.length, 0);
 await assert.rejects(f.register(), code('PROGRESS_MODEL_VERSION'));
});
test('queued registrations revalidate actual bytes before creating the new business database', async t => {
 const f = await progressFixture(t);
 const queuedAccess = { ...f.access, async serialize<T>(task: () => T | Promise<T>): Promise<T> { await f.library('unit-a', f.unitB); return f.access.serialize(task); } };
 await assert.rejects(f.store.register(queuedAccess, { projectId: f.access.projectId, libraryRecordId: 'unit-a', assetFingerprint: f.bundle.fingerprint, idempotencyKey: 'queue-register' }), code('PROGRESS_MODEL_VERSION'));
 assert.equal(existsSync(f.store.databasePath), false);
});
test('a command queued across midnight uses its actual commit business date', async t => {
 const f = await progressFixture(t), { scope } = await f.register(); f.time('2026-11-01T15:59:59.999Z');
 const queuedAccess = { ...f.access, async serialize<T>(task: () => T | Promise<T>): Promise<T> { f.time('2026-11-01T16:00:00.001Z'); return f.access.serialize(task); } };
 await f.store.set(queuedAccess, command(scope));
 const event = f.store.history(f.access, { scopeId: scope.scopeId }).events[0]; assert.equal(event.effectiveDate, '2026-11-02');
 f.store.runSnapshotJobs(); const summaries = f.store.snapshots(f.access); assert.deepEqual(summaries.snapshots[0].scopeIds, [scope.scopeId]); assert.equal('scopes' in summaries.snapshots[0], false);
 const original = f.store.snapshot(f.access, summaries.snapshots[0].snapshotId); assert.equal(original.scopes[0].counts.pending, 4);
});


test('failed day-end jobs can be manually requeued once, preserving completed snapshots and one audited receipt', async t => {
 const f = await progressFixture(t); await f.register();
 f.time('2026-11-02T01:00:00.000Z'); assert.equal(f.store.runSnapshotJobs().processed, 1);
 const original = f.store.snapshots(f.access, '2026-11-01', 'original').snapshots[0];
 const completed = f.store.jobs(f.access).jobs.find(job => job.businessDate === '2026-11-01');
 f.failSnapshots();
 for (let attempt = 0; attempt < 10; attempt++) {
  f.time(new Date(Date.parse('2026-11-03T00:00:00.000Z') + attempt * 3600000).toISOString());
  assert.equal(f.store.runSnapshotJobs().failed, 1);
 }
 const failed = f.store.jobs(f.access).jobs.find(job => job.businessDate === '2026-11-02');
 assert.equal(failed?.state, 'failed'); assert.equal(failed?.attempts, 10); assert.equal(failed?.error, 'SNAPSHOT_FAILED');
 assert.equal(f.store.snapshots(f.access, '2026-11-02').snapshots.length, 0);
 const request = { projectId: f.access.projectId, idempotencyKey: 'manual-job-retry', reason: 'Synthetic failure resolved' };
 const result = await f.store.retryJobs(f.access, request); assert.equal(result.retried, 1);
 const pending = f.store.jobs(f.access).jobs.find(job => job.id === failed!.id);
 assert.equal(pending?.state, 'pending'); assert.equal(pending?.attempts, 0); assert.equal(pending?.error, null); assert.equal(pending?.nextAttemptAt, f.now());
 assert.deepEqual(f.store.jobs(f.access).jobs.find(job => job.id === completed!.id), completed);
 assert.deepEqual(await f.store.retryJobs(f.access, request), result);
 f.failSnapshots(false); assert.equal(f.store.runSnapshotJobs().processed, 1);
 const afterCompletion = f.store.jobs(f.access).jobs;
 assert.equal(afterCompletion.find(job => job.id === failed!.id)?.state, 'complete');
 assert.deepEqual(await f.store.retryJobs(f.access, request), result);
 assert.deepEqual(f.store.jobs(f.access).jobs, afterCompletion, 'Replaying the receipt must not requeue completed work');
 assert.equal(f.store.snapshots(f.access, '2026-11-02').snapshots.length, 1);
 assert.equal(f.store.snapshot(f.access, original.snapshotId).checksum, original.checksum);
 await assert.rejects(f.store.retryJobs(f.access, { ...request, reason: 'Different request under the same key' }), code('PROGRESS_IDEMPOTENCY_CONFLICT'));
 const db = new DatabaseSync(f.store.databasePath, { readOnly: true }); db.exec('PRAGMA query_only=ON');
 try {
  const audits = db.prepare("SELECT data FROM progress_audit WHERE project_id=? AND operation_id=?").all(f.access.projectId, result.operationId) as { data: string }[];
  assert.equal(audits.length, 1); assert.equal(JSON.parse(audits[0].data).operation, 'snapshot.retry'); assert.equal(JSON.parse(audits[0].data).reason, request.reason);
  assert.equal(db.prepare('SELECT count(*) AS n FROM progress_receipts WHERE project_id=? AND key=?').get(f.access.projectId, request.idempotencyKey)!.n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM progress_operations WHERE id=?').get(result.operationId)!.n, 1);
 } finally { db.close(); }
});

test('manual day-end retry rejects non-admin authority and fresh permission loss while queued', async t => {
 const f = await progressFixture(t); await f.register(); f.time('2026-11-02T01:00:00.000Z'); f.failSnapshots(); f.store.runSnapshotJobs();
 const original = f.store.jobs(f.access).jobs, owner = f.access.actor;
 const worker = { ...owner, roles: ['worker'] as const, permissions: [...rolePermissions.worker] };
 const request = { projectId: f.access.projectId, idempotencyKey: 'forbidden-retry', reason: 'Must remain unchanged' };
 f.actor({ ...worker, roles: [...worker.roles] });
 await assert.rejects(f.store.retryJobs(f.access, request), code('FORBIDDEN'));
 assert.deepEqual(f.store.jobs(f.access).jobs, original);
 f.actor(owner);
 let queued = false;
 const queuedAccess = { ...f.access, async serialize<T>(task: () => T | Promise<T>): Promise<T> { queued = true; f.actor({ ...worker, roles: [...worker.roles] }); return f.access.serialize(task); } };
 await assert.rejects(f.store.retryJobs(queuedAccess, request), code('FORBIDDEN')); assert.equal(queued, true, 'Entry authorization passed before the queued downgrade');
 assert.deepEqual(f.store.jobs(f.access).jobs, original);
 const db = new DatabaseSync(f.store.databasePath, { readOnly: true }); db.exec('PRAGMA query_only=ON');
 try { assert.equal(db.prepare("SELECT count(*) AS n FROM progress_audit WHERE json_extract(data,'$.operation')='snapshot.retry'").get()!.n, 0); assert.equal(db.prepare('SELECT count(*) AS n FROM progress_receipts WHERE key=?').get(request.idempotencyKey)!.n, 0); }
 finally { db.close(); }
});
test('classified geometry dimensions persist manual overrides and restore automatic values without changing confirmed designs', async t => {
 const f = await progressFixture(t), { scope } = await f.register(), owner = f.access.actor;
 const measurements = [
  ['verticalSpan', 'source-z-span'], ['circularDiameter', 'source-validated-circle'],
  ['orientedLength', 'source-oriented-rectangle'], ['orientedWidth', 'source-oriented-rectangle'], ['orientedHeight', 'source-z-span'],
  ['nearestCenterSpacing', 'source-validated-center-spacing'],
 ] as const;
 const context = { projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, componentId: 'c0', reason: 'Synthetic classified measurement' };
 for (const [measurementKey, method] of measurements) {
  const value = { displayValue: null, unit: 'cm', anchor: [0, 0, 0], offset: [0, 0, 1], leader: true, visible: true,
   automatic: { value: 2, unit: 'm', method, geometryVersion: scope.assetFingerprint },
   design: { value: 2.5, unit: 'm', source: 'Synthetic checked design', verified: true } };
  const created = (await f.store.saveDocument(f.access, { ...context, measurementKey, idempotencyKey: 'classified-create-' + measurementKey, expectedRevision: 0, value }, 'annotation')).annotation as DimensionAnnotation;
  assert.equal(created.revision, 1); assert.deepEqual(created.value.automatic, value.automatic);
  f.actor({ ...owner, roles: ['worker'], permissions: [...rolePermissions.worker] });
  const manual = (await f.store.saveDocument(f.access, { ...context, measurementKey, idempotencyKey: 'classified-manual-' + measurementKey, expectedRevision: 1, value: { ...value, displayValue: 250 } }, 'annotation')).annotation as DimensionAnnotation;
  assert.equal(manual.value.displayValue, 250); assert.deepEqual(manual.value.automatic, value.automatic); assert.deepEqual(manual.value.design, value.design);
  const restored = (await f.store.saveDocument(f.access, { ...context, measurementKey, idempotencyKey: 'classified-restore-' + measurementKey, expectedRevision: 2, value }, 'annotation')).annotation as DimensionAnnotation;
  assert.equal(restored.annotationId, created.annotationId); assert.equal(restored.revision, 3); assert.equal(restored.value.displayValue, null);
  assert.deepEqual(restored.value.automatic, value.automatic); assert.deepEqual(restored.value.design, value.design);
  f.actor(owner);
 }
 const reopened = f.open(), records = reopened.document<DimensionAnnotation>(f.access, scope.scopeId, 'annotation');
 assert.equal(records.length, measurements.length);
 for (const [measurementKey, method] of measurements) { const saved = records.find(value => value.measurementKey === measurementKey)!; assert.equal(saved.revision, 3); assert.equal(saved.value.displayValue, null); assert.equal(saved.value.automatic!.method, method); assert.equal(saved.value.design!.verified, true); assert.equal(saved.value.design!.value, 2.5); }
 assert.equal(reopened.audit(f.access, scope.scopeId).audit.length, 1 + measurements.length * 3);
});

test('classified dimension keys reject mismatched methods, readonly statistics, wrong versions and invalid units atomically', async t => {
 const f = await progressFixture(t), { scope } = await f.register();
 const value = { displayValue: null, unit: 'm', anchor: [0, 0, 0], offset: [0, 0, 0], leader: true, visible: true,
  automatic: { value: 2, unit: 'm', method: 'source-z-span', geometryVersion: scope.assetFingerprint } };
 const context = { projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, componentId: 'c0', expectedRevision: 0, reason: 'Invalid classified measurement must not persist' };
 let sequence = 0;
 const reject = async (measurementKey: string, input: unknown, error: string) => assert.rejects(f.store.saveDocument(f.access, { ...context, measurementKey, idempotencyKey: 'invalid-dimension-' + (++sequence), value: input }, 'annotation'), code(error));
 for (const [measurementKey, method] of [['axisX', 'source-z-span'], ['verticalSpan', 'source-validated-circle'], ['circularDiameter', 'source-axis-aabb'], ['orientedLength', 'source-z-span'], ['nearestCenterSpacing', 'arbitrary-method']]) {
  await reject(measurementKey, { ...value, automatic: { ...value.automatic, method } }, 'DIMENSION_METHOD');
 }
 for (const measurementKey of ['count', 'sameTypeCount', 'sourceTopZ', 'sourceBottomZ', 'unknownMetric']) await reject(measurementKey, value, 'DIMENSION_KEY');
 await reject('custom:fake-automatic', value, 'DIMENSION_AUTOMATIC');
 await reject('verticalSpan', { ...value, automatic: { ...value.automatic, geometryVersion: 'unrelated-geometry' } }, 'DIMENSION_VERSION');
 await reject('verticalSpan', { ...value, automatic: { ...value.automatic, value: -2 } }, 'HOLOGRAM_NUMBER');
 await reject('verticalSpan', { ...value, automatic: { ...value.automatic, unit: 'count' } }, 'DIMENSION_UNIT');
 assert.deepEqual(f.store.document(f.access, scope.scopeId, 'annotation'), []); assert.equal(f.store.audit(f.access, scope.scopeId).audit.length, 1);
});