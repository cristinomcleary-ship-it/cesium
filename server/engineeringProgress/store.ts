import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { EngineeringCatalog } from '../../src/engineeringComponents/catalog.ts';
import type { Actor } from '../management/domain.ts';
import type { ManagementProject } from '../../src/managementTypes.ts';
import type { EngineeringProgressScope, EngineeringInstanceBinding, ProgressState, ProgressComponentState, ProgressEvent, ProgressSnapshot, ProgressOperationResult, HologramResource, HologramDisplayConfig, DimensionAnnotation } from '../../src/constructionProgress/types.ts';
import type { EngineeringModelRegistry } from './modelRegistry.ts';
import { authorize, businessDate, canonical, capabilities, check, dayEnd, dayStart, digest, fields, fingerprint, key, ManagementError, nextDate, object, revision, selectMembers, status, text, validDate } from './domain.ts';
import { validateAnnotation, validateDisplay } from './values.ts';
export type ProgressAccess = { projectId: string; actor: Actor; fresh(): Actor; project(): ManagementProject; serialize<T>(task: () => T | Promise<T>): Promise<T> };
export type EngineeringProgressOptions = { directory: string; registry: EngineeringModelRegistry; now?: () => string; beforeCommit?: () => void; beforeSnapshotCommit?: () => void; snapshotIntervalMs?: number };
type JsonRow = { data: string };
type ScopeRow = JsonRow & { catalog: string; structures: string };
type SnapshotJob = { id: string; project_id: string; business_date: string; cutoff: number; view: string; attempts: number; state: string; next_at: string; error: string | null };
export function createEngineeringProgressStore(options: EngineeringProgressOptions) {
 const now = options.now ?? (() => new Date().toISOString()), databasePath = join(options.directory, 'engineering-state.sqlite');
 let connection: DatabaseSync | undefined, closed = false;
 const catalogs = new Map<string, EngineeringCatalog>();
 function db(write = false): DatabaseSync | undefined {
  check(!closed, 'PROGRESS_CLOSED', '工程状态服务已关闭', 503);
  if (connection) return connection;
  if (!write && !existsSync(databasePath)) return;
  if (write) mkdirSync(options.directory, { recursive: true });
  const existed = existsSync(databasePath), opened = new DatabaseSync(databasePath);
  const version = Number((opened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  if (version > 1 || existed && version !== 1) { opened.close(); throw new ManagementError(503, 'PROGRESS_SCHEMA_UNSUPPORTED', '新业务库版本不兼容，原文件保留，其他功能不受影响'); }
  opened.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  if (!existed) opened.exec(`PRAGMA journal_mode=WAL; BEGIN IMMEDIATE;
   CREATE TABLE engineering_scopes(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,fingerprint TEXT NOT NULL,data TEXT NOT NULL,catalog TEXT NOT NULL,structures TEXT NOT NULL);
   CREATE TABLE engineering_bindings(project_id TEXT NOT NULL,library_record_id TEXT NOT NULL,scope_id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(project_id,library_record_id));
   CREATE TABLE component_progress(scope_id TEXT NOT NULL,component_id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(scope_id,component_id));
   CREATE TABLE progress_operations(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,scope_id TEXT NOT NULL,actor_id TEXT NOT NULL,recorded_at TEXT NOT NULL,scope_revision INTEGER NOT NULL,data TEXT NOT NULL);
   CREATE TABLE progress_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,project_id TEXT NOT NULL,scope_id TEXT NOT NULL,component_id TEXT NOT NULL,recorded_at TEXT NOT NULL,effective_at TEXT NOT NULL,data TEXT NOT NULL);
   CREATE INDEX progress_events_scope_time ON progress_events(scope_id,effective_at,seq);
   CREATE TABLE progress_receipts(project_id TEXT NOT NULL,actor_id TEXT NOT NULL,key TEXT NOT NULL,request_hash TEXT NOT NULL,operation_id TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(project_id,actor_id,key));
   CREATE TABLE progress_audit(seq INTEGER PRIMARY KEY AUTOINCREMENT,project_id TEXT NOT NULL,scope_id TEXT NOT NULL,actor_id TEXT NOT NULL,operation_id TEXT NOT NULL,recorded_at TEXT NOT NULL,data TEXT NOT NULL);
   CREATE TABLE progress_daily_snapshots(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,business_date TEXT NOT NULL,revision INTEGER NOT NULL,view TEXT NOT NULL,cutoff INTEGER NOT NULL,data TEXT NOT NULL,UNIQUE(project_id,business_date,revision));
   CREATE TABLE progress_snapshot_jobs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,business_date TEXT NOT NULL,cutoff INTEGER NOT NULL,view TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL,next_at TEXT NOT NULL,error TEXT);
   CREATE TABLE engineering_documents(id TEXT NOT NULL,project_id TEXT NOT NULL,scope_id TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(id,kind));
   PRAGMA user_version=1; COMMIT;`);
  connection = opened; return opened;
 }
 function access(a: ProgressAccess, permission: 'read' | 'field' | 'admin' | 'confirm' = 'read') { const actor = a.fresh(); authorize(actor, permission); check(a.project().id === a.projectId, 'PROGRESS_PROJECT', '项目上下文不一致', 403); return actor; }
 function scoped(projectId: string, scopeId: string): EngineeringProgressScope {
  const row = db()?.prepare('SELECT data FROM engineering_scopes WHERE id=? AND project_id=?').get(key(scopeId), projectId) as JsonRow | undefined;
  check(row, 'PROGRESS_SCOPE_NOT_FOUND', '工程作用域不存在', 404); return JSON.parse(row.data);
 }
 function allScopes(projectId?: string): EngineeringProgressScope[] { const c = db(); if (!c) return []; const rows = projectId ? c.prepare('SELECT data FROM engineering_scopes WHERE project_id=? ORDER BY id').all(projectId) : c.prepare('SELECT data FROM engineering_scopes ORDER BY project_id,id').all(); return (rows as JsonRow[]).map(r => JSON.parse(r.data)); }
 function catalogFor(scope: EngineeringProgressScope) {
  const cached = catalogs.get(scope.scopeId); if (cached) { check(cached.components.length === scope.componentCount && cached.orderFingerprint === scope.orderFingerprint && digest(canonical(cached.components.map(c => c.id))) === scope.memberDigest, 'PROGRESS_CATALOG_CORRUPT', '登记目录完整性校验失败', 503); return cached; }
  const row = db()!.prepare('SELECT catalog,structures FROM engineering_scopes WHERE id=?').get(scope.scopeId) as ScopeRow;
  const catalog = new EngineeringCatalog(JSON.parse(row.catalog), { assetFingerprint: scope.assetFingerprint, structureIndex: JSON.parse(row.structures) });
  check(catalog.components.length === scope.componentCount && digest(canonical(catalog.components.map(c => c.id))) === scope.memberDigest && catalog.orderFingerprint === scope.orderFingerprint, 'PROGRESS_CATALOG_CORRUPT', '登记目录完整性校验失败', 503); catalogs.set(scope.scopeId, catalog); return catalog;
 }
 function stateFor(scope: EngineeringProgressScope): ProgressState {
  const rows = db()!.prepare('SELECT data FROM component_progress WHERE scope_id=?').all(scope.scopeId) as JsonRow[];
  const states = new Map(rows.map(r => { const state = JSON.parse(r.data) as ProgressComponentState; return [state.componentId, state] as const; }));
  const counts = { pending: 0, inProgress: 0, completed: 0, total: scope.componentCount }, catalog = catalogFor(scope);
  check([...states.keys()].every(id => catalog.itemsById.get(id)?.kind === 'component'), 'PROGRESS_STATE_CORRUPT', '状态含目录以外构件', 503);
  const components = catalog.components.map(c => { const value = states.get(c.id) ?? { componentId: c.id, status: 'pending' as const, revision: 0, source: 'default' as const }; status(value.status); counts[value.status]++; return value; });
  return { scope, components, counts };
 }
 function eventsFor(projectId: string, scopeId: string, cutoff = Number.MAX_SAFE_INTEGER): ProgressEvent[] { return (db()!.prepare('SELECT seq,data FROM progress_events WHERE project_id=? AND scope_id=? AND seq<=? ORDER BY effective_at,seq').all(projectId, scopeId, cutoff) as { seq: number; data: string }[]).map(r => ({ ...JSON.parse(r.data), eventSeq: Number(r.seq) })); }
 function eventState(scope: EngineeringProgressScope, until: string, cutoff: number, knowledgeTime?: string): ProgressState {
  const states = new Map<string, ProgressComponentState>(), catalog = catalogFor(scope);
  for (const event of eventsFor(scope.projectId, scope.scopeId, cutoff)) {
   if (event.effectiveAt >= until || knowledgeTime && event.recordedAt >= knowledgeTime) continue;
   check(catalog.itemsById.get(event.componentId)?.kind === 'component', 'PROGRESS_HISTORY_CORRUPT', '历史包含目录外构件', 503);
   states.set(event.componentId, { componentId: event.componentId, status: event.newStatus, revision: event.afterRevision, source: 'event', updatedAt: event.recordedAt, lastEventId: event.eventId });
  }
  const counts = { pending: 0, inProgress: 0, completed: 0, total: scope.componentCount };
  const components = catalog.components.map(c => { const value = states.get(c.id) ?? { componentId: c.id, status: 'pending' as const, revision: 0, source: 'default' as const }; counts[value.status]++; return value; });
  const at = knowledgeTime ?? new Date(Date.parse(now()) + 1).toISOString();
  const rev = db()!.prepare('SELECT max(scope_revision) AS n FROM progress_operations WHERE scope_id=? AND recorded_at<?').get(scope.scopeId, at) as { n: number | null };
  return { scope: { ...scope, scopeRevision: Number(rev.n ?? 1) }, components, counts };
 }
 async function verify(scope: EngineeringProgressScope) { const model = await options.registry.library(scope.projectId, scope.canonicalLibraryRecordId); const row = db()!.prepare('SELECT data FROM engineering_bindings WHERE project_id=? AND library_record_id=?').get(scope.projectId, scope.canonicalLibraryRecordId) as JsonRow | undefined; const binding: EngineeringInstanceBinding | undefined = row ? JSON.parse(row.data) : undefined; check(binding?.modelSha256 === model.modelSha256 && binding.unitId === model.unitId && model.bundle.fingerprint === scope.assetFingerprint && model.bundle.catalog.orderFingerprint === scope.orderFingerprint, 'PROGRESS_MODEL_VERSION', '登记模型版本已变化，请显式登记新版本', 409); }
 function contextInput(a: ProgressAccess, raw: unknown) { const input = object(raw); check(input.projectId === a.projectId, 'PROGRESS_PROJECT_MISMATCH', '请求项目与认证项目不一致', 403); key(input.idempotencyKey, '幂等键'); return input; }
 function conflict(expected: unknown, actual: number) { if (revision(expected) !== actual) throw new ManagementError(409, 'PROGRESS_CONFLICT', '修订冲突，请刷新后重试', { expected, actual }); }
 function receipt(c: DatabaseSync, a: ProgressAccess, actor: Actor, input: Record<string, unknown>, operation: string): unknown | undefined {
  const old = c.prepare('SELECT request_hash,result FROM progress_receipts WHERE project_id=? AND actor_id=? AND key=?').get(a.projectId, actor.id, String(input.idempotencyKey)) as { request_hash: string; result: string } | undefined;
  if (!old) return; check(old.request_hash === digest(canonical({ operation, input })), 'PROGRESS_IDEMPOTENCY_CONFLICT', '同一幂等键不能用于不同请求', 409); return JSON.parse(old.result);
 }
 function record(c: DatabaseSync, a: ProgressAccess, actor: Actor, input: Record<string, unknown>, operation: string, operationId: string, scopeId: string, scopeRevision: number, result: unknown, before?: unknown) {
  const at = now();
  c.prepare('INSERT INTO progress_operations VALUES(?,?,?,?,?,?,?)').run(operationId, a.projectId, scopeId, actor.id, at, scopeRevision, JSON.stringify({ operation, selector: input.selector, selectionDigest: input.selector ? digest(canonical(input.selector)) : undefined, result }));
  c.prepare('INSERT INTO progress_receipts VALUES(?,?,?,?,?,?)').run(a.projectId, actor.id, String(input.idempotencyKey), digest(canonical({ operation, input })), operationId, JSON.stringify(result));
  c.prepare('INSERT INTO progress_audit(project_id,scope_id,actor_id,operation_id,recorded_at,data) VALUES(?,?,?,?,?,?)').run(a.projectId, scopeId, actor.id, operationId, at, JSON.stringify({ operation, reason: input.reason ?? '', before, after: result, permissionBasis: { permissions: actor.permissions, authMode: actor.authMode } }));
 }
 async function write<T>(a: ProgressAccess, input: Record<string, unknown>, permission: 'field' | 'admin' | 'confirm', operation: string, action: (c: DatabaseSync, actor: Actor, operationId: string) => T, validate?: () => Promise<void>): Promise<T> {
  return a.serialize(async () => { access(a, permission); await validate?.(); const actor = access(a, permission), c = db(true)!; const old = receipt(c, a, actor, input, operation); if (old !== undefined) return old as T;
   c.exec('BEGIN IMMEDIATE'); try { const result = action(c, actor, randomUUID()); options.beforeCommit?.(); c.exec('COMMIT'); return result; } catch (error) { c.exec('ROLLBACK'); throw error; }
  });
 }
 function scopes(a: ProgressAccess, libraryRecordId?: string) {
  const actor = access(a), project = a.project(), list = allScopes(a.projectId);
  const bindings = (db()?.prepare('SELECT data FROM engineering_bindings WHERE project_id=? ORDER BY library_record_id').all(a.projectId) ?? []) as JsonRow[];
  const mapped = bindings.map(r => JSON.parse(r.data) as EngineeringInstanceBinding);
  return { available: true, initialized: !!db(), scopes: libraryRecordId ? list.filter(s => mapped.some(b => b.scopeId === s.scopeId && b.libraryRecordId === libraryRecordId)) : list, bindings: libraryRecordId ? mapped.filter(b => b.libraryRecordId === libraryRecordId) : mapped, capabilities: capabilities(actor), businessToday: businessDate(now(), project.timezone), timezone: project.timezone };
 }
 async function register(a: ProgressAccess, raw: unknown) {
  access(a, 'admin'); const input = contextInput(a, raw); fields(input, ['projectId', 'libraryRecordId', 'assetFingerprint', 'idempotencyKey', 'scopeId', 'expectedScopeRevision']);
  const model = await options.registry.library(a.projectId, text(input.libraryRecordId, '资料编号', 80));
  check(fingerprint(input.assetFingerprint) === model.bundle.fingerprint, 'PROGRESS_MODEL_VERSION', '客户端模型指纹与实际资源不一致', 409);
  return write(a, input, 'admin', 'scope.register', (c, actor, operationId) => {
   const oldBinding = c.prepare('SELECT data FROM engineering_bindings WHERE project_id=? AND library_record_id=?').get(a.projectId, model.libraryRecordId) as JsonRow | undefined;
   if (oldBinding) { const binding = JSON.parse(oldBinding.data) as EngineeringInstanceBinding; check(!input.scopeId || input.scopeId === binding.scopeId, 'PROGRESS_BINDING_CONFLICT', '此资料已绑定其他工程实体', 409); const scope = scoped(a.projectId, binding.scopeId); check(scope.assetFingerprint === model.bundle.fingerprint && binding.modelSha256 === model.modelSha256 && binding.unitId === model.unitId, 'PROGRESS_MODEL_VERSION', '请显式登记新模型版本', 409); const result = { scope, binding, operationId }; record(c, a, actor, input, 'scope.register', operationId, scope.scopeId, scope.scopeRevision, result); return result; }
   let scope: EngineeringProgressScope;
   if (input.scopeId) { scope = scoped(a.projectId, key(input.scopeId)); conflict(input.expectedScopeRevision, scope.scopeRevision); check(scope.assetFingerprint === model.bundle.fingerprint, 'PROGRESS_MODEL_VERSION', '关联工程实体必须使用同一核验版本', 409); }
   else {
    const cat = model.bundle.catalog, project = a.project(), at = now();
    scope = { scopeId: randomUUID(), projectId: a.projectId, canonicalLibraryRecordId: model.libraryRecordId, assetFingerprint: model.bundle.fingerprint, modelRevision: cat.revision, catalogSha256: model.bundle.hashes.catalog, modelSha256: model.bundle.hashes.fullModel, indexSha256: model.bundle.hashes.index, orderFingerprint: cat.orderFingerprint, memberDigest: digest(canonical(cat.components.map(c => c.id))), componentCount: cat.components.length, referenceCount: cat.references.length, timezone: project.timezone, registeredAt: at, coverageStartDate: businessDate(at, project.timezone), scopeRevision: 1 };
    c.prepare('INSERT INTO engineering_scopes VALUES(?,?,?,?,?,?)').run(scope.scopeId, a.projectId, scope.assetFingerprint, JSON.stringify(scope), JSON.stringify(model.bundle.rawCatalog), JSON.stringify(model.bundle.rawIndex));
   }
   const binding: EngineeringInstanceBinding = { projectId: a.projectId, libraryRecordId: model.libraryRecordId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, modelSha256: model.modelSha256, unitId: model.unitId, revision: 1, registeredAt: now() };
   c.prepare('INSERT INTO engineering_bindings VALUES(?,?,?,?)').run(a.projectId, model.libraryRecordId, scope.scopeId, JSON.stringify(binding));
   const result = { scope, binding, operationId }; record(c, a, actor, input, 'scope.register', operationId, scope.scopeId, scope.scopeRevision, result); return result;
  }, async () => { const latest = await options.registry.library(a.projectId, model.libraryRecordId); check(latest.modelSha256 === model.modelSha256 && latest.bundle.fingerprint === model.bundle.fingerprint && latest.unitId === model.unitId, 'PROGRESS_MODEL_VERSION', '排队期间模型发生变化', 409); });
 }
 function state(a: ProgressAccess, scopeId: string) { access(a); const scope = scoped(a.projectId, scopeId); return { ...stateFor(scope), businessToday: businessDate(now(), scope.timezone), timezone: scope.timezone }; }
 function catalog(a: ProgressAccess, scopeId: string) { access(a); const scope = scoped(a.projectId, scopeId), catalog = catalogFor(scope); return { scope, components: catalog.components, groups: catalog.groups }; }
 function maxSeq(projectId: string, before?: string) { const c = db(); if (!c) return 0; const row = before ? c.prepare('SELECT max(seq) AS n FROM progress_events WHERE project_id=? AND recorded_at<?').get(projectId, before) : c.prepare('SELECT max(seq) AS n FROM progress_events WHERE project_id=?').get(projectId); return Number((row as { n: number | null }).n ?? 0); } function makeSnapshot(projectId: string, date: string, view: 'original' | 'corrected', cutoff: number, at: string): ProgressSnapshot {
  const c = db()!, scopes = allScopes(projectId).filter(s => s.coverageStartDate <= date);
  check(scopes.length > 0, 'PROGRESS_NO_COVERAGE', '该日尚无已登记工程，不能伪造历史', 404);
  const timezone = scopes[0].timezone; check(scopes.every(s => s.timezone === timezone), 'PROGRESS_TIMEZONE_CHANGED', '工程时区版本不一致，需明确迁移', 409);
  const end = dayEnd(date, timezone), actualCutoff = view === 'original' ? maxSeq(projectId, end) : cutoff;
  const previous = c.prepare('SELECT data FROM progress_daily_snapshots WHERE project_id=? AND business_date=? ORDER BY revision DESC LIMIT 1').get(projectId, date) as JsonRow | undefined;
  const prev: ProgressSnapshot | undefined = previous ? JSON.parse(previous.data) : undefined;
  const states = scopes.map(s => eventState(s, end, actualCutoff, view === 'original' ? end : undefined));
  const payload = { scopes: states, memberCount: states.reduce((n, s) => n + s.components.length, 0) };
  const snapshot: ProgressSnapshot = { snapshotId: randomUUID(), projectId, businessDate: date, snapshotRevision: (prev?.snapshotRevision ?? 0) + 1, timezone, mode: view === 'corrected' ? 'corrected' : nextDate(date) === businessDate(at, timezone) ? 'normal' : 'backfill', view, knowledgeCutoffSeq: actualCutoff, createdAt: at, ...payload, checksum: digest(canonical(payload)), algorithmVersion: 1, ...(prev ? { supersedesSnapshotId: prev.snapshotId } : {}) };
  c.prepare('INSERT INTO progress_daily_snapshots VALUES(?,?,?,?,?,?,?)').run(snapshot.snapshotId, projectId, date, snapshot.snapshotRevision, view, actualCutoff, JSON.stringify(snapshot)); return snapshot;
 }
 function enqueueJob(c: DatabaseSync, projectId: string, date: string, view: 'original' | 'corrected', cutoff: number) { const jobId = digest([projectId, date, view, cutoff, 1].join('|')); c.prepare('INSERT OR IGNORE INTO progress_snapshot_jobs VALUES(?,?,?,?,?,?,0,?,NULL)').run(jobId, projectId, date, cutoff, view, 'pending', now()); }
 async function set(a: ProgressAccess, raw: unknown, correction = false): Promise<ProgressOperationResult> {
  access(a, correction ? 'confirm' : 'field'); const input = contextInput(a, raw);
  fields(input, ['projectId', 'scopeId', 'assetFingerprint', 'expectedScopeRevision', 'idempotencyKey', 'selector', 'status', 'expectedComponentRevisions', 'reason', ...(correction ? ['effectiveDate', 'expectedSnapshotRevision'] : ['type'])]);
  if (!correction) check(input.type === 'componentProgress.set', 'PROGRESS_COMMAND', '施工进度命令无效');
  const originalScope = scoped(a.projectId, key(input.scopeId)); check(fingerprint(input.assetFingerprint) === originalScope.assetFingerprint, 'PROGRESS_MODEL_VERSION', '模型版本不一致', 409);
  const targetStatus = status(input.status), reason = correction ? text(input.reason, '更正原因', 2000) : input.reason === undefined ? '' : text(input.reason, '原因', 2000);
  const requestedDate = correction ? validDate(input.effectiveDate) : undefined;
  if (requestedDate) check(requestedDate >= originalScope.coverageStartDate && requestedDate < businessDate(now(), originalScope.timezone), 'PROGRESS_CORRECTION_DATE', '仅可更正登记后已结束的工程日期');
  return write(a, input, correction ? 'confirm' : 'field', correction ? 'progress.correct' : 'progress.set', (c, actor, operationId) => {
   const scope = scoped(a.projectId, originalScope.scopeId), at = now(), effectiveDate = requestedDate ?? businessDate(at, scope.timezone); conflict(input.expectedScopeRevision, scope.scopeRevision);
   const ids = selectMembers(catalogFor(scope), input.selector), before = stateFor(scope), byId = new Map(before.components.map(s => [s.componentId, s]));
   if (input.expectedComponentRevisions !== undefined) { const expected = object(input.expectedComponentRevisions), members = new Set(ids); check(Object.keys(expected).every(id => members.has(id)), 'PROGRESS_MEMBER', '乐观锁包含批次外构件'); for (const [id, expectedRevision] of Object.entries(expected)) conflict(expectedRevision, byId.get(id)!.revision); }
   if (correction) { const snap = c.prepare('SELECT max(revision) AS n FROM progress_daily_snapshots WHERE project_id=? AND business_date=?').get(a.projectId, effectiveDate) as { n: number | null }; check(snap.n !== null, 'PROGRESS_SNAPSHOT_REQUIRED', '目标日完整历史尚未生成，请等待后台补追', 409); conflict(input.expectedSnapshotRevision, Number(snap.n)); }
   const effectiveAt = correction ? new Date(Date.parse(dayEnd(effectiveDate, scope.timezone)) - 1).toISOString() : at;
   const historical = correction ? new Map(eventState(scope, dayEnd(effectiveDate, scope.timezone), maxSeq(a.projectId)).components.map(s => [s.componentId, s])) : byId;
   const insert = c.prepare('INSERT INTO progress_events(id,project_id,scope_id,component_id,recorded_at,effective_at,data) VALUES(?,?,?,?,?,?,?)');
   const save = c.prepare('INSERT INTO component_progress VALUES(?,?,?) ON CONFLICT(scope_id,component_id) DO UPDATE SET data=excluded.data');
   const changed = new Set<string>();
   for (const id of ids) {
    const previous = byId.get(id)!, from = historical.get(id)!;
    if (from.status === targetStatus) continue;
    const event: Omit<ProgressEvent, 'eventSeq'> = { eventId: randomUUID(), operationId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, componentId: id, previousStatus: from.status, newStatus: targetStatus, beforeRevision: previous.revision, afterRevision: previous.revision + 1, recordedAt: at, effectiveAt, effectiveDate, actorId: actor.id, reason, kind: correction ? 'correction' : 'set', ...(correction && from.lastEventId ? { supersedes: from.lastEventId } : {}) };
    insert.run(event.eventId, a.projectId, scope.scopeId, id, at, effectiveAt, JSON.stringify(event));
    if (!correction) save.run(scope.scopeId, id, JSON.stringify({ componentId: id, status: targetStatus, revision: event.afterRevision, source: 'event', updatedAt: at, lastEventId: event.eventId } satisfies ProgressComponentState));
    changed.add(id);
   }
   if (changed.size > 0) {
    scope.scopeRevision++; c.prepare('UPDATE engineering_scopes SET data=? WHERE id=?').run(JSON.stringify(scope), scope.scopeId);
    if (correction) {
     const projected = new Map(eventState(scope, new Date(Date.parse(at) + 1).toISOString(), maxSeq(a.projectId)).components.map(s => [s.componentId, s]));
     for (const id of changed) { const value = projected.get(id)!; save.run(scope.scopeId, id, JSON.stringify({ ...value, revision: byId.get(id)!.revision + 1 })); }
     const today = businessDate(at, scope.timezone), cutoff = maxSeq(a.projectId); for (let date = effectiveDate; date < today; date = nextDate(date)) enqueueJob(c, a.projectId, date, 'corrected', cutoff);
    }
   }
   const result = { operationId, scopeRevision: scope.scopeRevision, changedCount: changed.size, noOp: changed.size === 0, state: stateFor(scope) }; record(c, a, actor, input, correction ? 'progress.correct' : 'progress.set', operationId, scope.scopeId, scope.scopeRevision, result, { selector: input.selector, resolvedMemberDigest: digest(canonical(ids)), effectiveDate, changedCount: changed.size }); return result;
  }, () => verify(originalScope));
 }
 /** Persisted bounded jobs survive process downtime. BEGIN IMMEDIATE serializes workers and publication. */
 function runSnapshotJobs(limit = 32) {
  const c = db(); if (!c) return { processed: 0, failed: 0, pending: 0 };
  const at = now(), projects = new Map<string, EngineeringProgressScope[]>();
  for (const scope of allScopes()) { const list = projects.get(scope.projectId) ?? []; list.push(scope); projects.set(scope.projectId, list); }
  c.exec('BEGIN IMMEDIATE'); try {
   for (const [projectId, scopes] of projects) {
    const today = businessDate(at, scopes[0].timezone), start = scopes.reduce((min, s) => s.coverageStartDate < min ? s.coverageStartDate : min, today);
    let budget = 36600; for (let date = start; date < today && budget-- > 0; date = nextDate(date)) {
     if (!c.prepare('SELECT id FROM progress_daily_snapshots WHERE project_id=? AND business_date=? AND view=?').get(projectId, date, 'original')) enqueueJob(c, projectId, date, 'original', 0);
    }
   }
   c.exec('COMMIT');
  } catch (error) { c.exec('ROLLBACK'); throw error; }
  let processed = 0, failed = 0;
  for (let n = 0; n < limit; n++) {
   c.exec('BEGIN IMMEDIATE'); let job: SnapshotJob | undefined;
   try {
    job = c.prepare("SELECT * FROM progress_snapshot_jobs WHERE state='pending' AND next_at<=? ORDER BY business_date,CASE view WHEN 'original' THEN 0 ELSE 1 END,cutoff LIMIT 1").get(at) as SnapshotJob | undefined;
    if (!job) { c.exec('COMMIT'); break; }
    const existing = c.prepare('SELECT id FROM progress_daily_snapshots WHERE project_id=? AND business_date=? AND view=? AND cutoff=?').get(job.project_id, job.business_date, job.view, job.view === 'original' ? maxSeq(job.project_id, dayEnd(job.business_date, allScopes(job.project_id)[0].timezone)) : job.cutoff);
    if (!existing) makeSnapshot(job.project_id, job.business_date, job.view as 'original' | 'corrected', job.cutoff, at);
    options.beforeSnapshotCommit?.();
    c.prepare("UPDATE progress_snapshot_jobs SET state='complete',attempts=attempts+1,error=NULL WHERE id=?").run(job.id);
    c.exec('COMMIT'); processed++;
   } catch (error) {
    c.exec('ROLLBACK'); failed++; if (job) c.prepare("UPDATE progress_snapshot_jobs SET attempts=attempts+1,next_at=?,error=?,state=CASE WHEN attempts>=9 THEN 'failed' ELSE 'pending' END WHERE id=?").run(new Date(Date.parse(at) + Math.min(3600000, 1000 * 2 ** Math.min(job.attempts, 12))).toISOString(), error instanceof ManagementError ? error.code : 'SNAPSHOT_FAILED', job.id);
   }
  }
  return { processed, failed, pending: Number((c.prepare("SELECT count(*) AS n FROM progress_snapshot_jobs WHERE state!='complete'").get() as { n: number }).n) };
 }
 function snapshots(a: ProgressAccess, date?: string, view: 'original' | 'corrected' = 'corrected') {
  access(a); if (date) validDate(date); const project = a.project();
  const rows = (db()?.prepare("SELECT json_remove(s.data,'$.scopes') AS data,(SELECT json_group_array(json_extract(value,'$.scope.scopeId')) FROM json_each(s.data,'$.scopes')) AS scope_ids FROM progress_daily_snapshots s WHERE s.project_id=? AND (? IS NULL OR s.business_date=?) AND s.revision=(SELECT max(v.revision) FROM progress_daily_snapshots v WHERE v.project_id=s.project_id AND v.business_date=s.business_date AND (?='corrected' OR v.view='original')) ORDER BY s.business_date").all(a.projectId, date ?? null, date ?? null, view) ?? []) as (JsonRow & { scope_ids: string })[];
  return { snapshots: rows.map(r => ({ ...JSON.parse(r.data), scopeIds: JSON.parse(r.scope_ids) })), businessToday: businessDate(now(), project.timezone), timezone: project.timezone, view };
 }
 function snapshot(a: ProgressAccess, id: string) { access(a); const row = db()?.prepare('SELECT data FROM progress_daily_snapshots WHERE id=? AND project_id=?').get(key(id), a.projectId) as JsonRow | undefined; check(row, 'PROGRESS_SNAPSHOT_NOT_FOUND', '历史快照不存在', 404); const s = JSON.parse(row.data) as ProgressSnapshot; check(digest(canonical({ scopes: s.scopes, memberCount: s.memberCount })) === s.checksum && s.scopes.reduce((n, v) => n + v.components.length, 0) === s.memberCount, 'PROGRESS_SNAPSHOT_CORRUPT', '快照完整性校验失败', 503); return s; }
 function history(a: ProgressAccess, options: { scopeId: string; componentId?: string; businessDate?: string; after?: number; limit?: number }) {
  access(a); const scope = scoped(a.projectId, options.scopeId); if (options.componentId) check(catalogFor(scope).itemsById.get(options.componentId)?.kind === 'component', 'PROGRESS_MEMBER', '构件不存在', 404);
  const after = revision(options.after ?? 0), limit = revision(options.limit ?? 100); check(limit > 0 && limit <= 1000, 'PROGRESS_LIMIT', '历史每页最多1000条'); if (options.businessDate) validDate(options.businessDate);
  const clauses = ['project_id=?', 'scope_id=?', 'seq>?'], values: (string | number)[] = [a.projectId, scope.scopeId, after];
  if (options.componentId) { clauses.push('component_id=?'); values.push(options.componentId); }
  if (options.businessDate) { clauses.push('effective_at>=?', 'effective_at<?'); values.push(dayStart(options.businessDate, scope.timezone), dayEnd(options.businessDate, scope.timezone)); }
  const records = (db()!.prepare('SELECT seq,data FROM progress_events WHERE ' + clauses.join(' AND ') + ' ORDER BY seq LIMIT ?').all(...values, limit) as { seq: number; data: string }[]).map(row => ({ ...JSON.parse(row.data), eventSeq: Number(row.seq) } as ProgressEvent));
  return { events: records, nextAfter: records.at(-1)?.eventSeq ?? after, limit };
 }
 function operation(a: ProgressAccess, operationId: string) { const actor = access(a); const row = db()?.prepare('SELECT data,actor_id FROM progress_operations WHERE id=? AND project_id=?').get(key(operationId), a.projectId) as JsonRow & { actor_id: string } | undefined; check(row && (row.actor_id === actor.id || actor.permissions.includes('admin')), 'PROGRESS_OPERATION_NOT_FOUND', '操作回执不存在', 404); return JSON.parse(row.data).result; }
 function jobs(a: ProgressAccess) { access(a); return { jobs: db()?.prepare('SELECT id,business_date AS businessDate,view,state,attempts,next_at AS nextAttemptAt,error FROM progress_snapshot_jobs WHERE project_id=? ORDER BY business_date DESC LIMIT 500').all(a.projectId) ?? [] }; }
 async function retryJobs(a: ProgressAccess, raw: unknown) { access(a, 'admin'); const input = contextInput(a, raw); fields(input, ['projectId', 'idempotencyKey', 'reason']); text(input.reason, '重试原因'); return write(a, input, 'admin', 'snapshot.retry', (c, actor, operationId) => { const changes = c.prepare("UPDATE progress_snapshot_jobs SET state='pending',attempts=0,next_at=?,error=NULL WHERE project_id=? AND state!='complete'").run(now(), a.projectId); const result = { operationId, retried: Number(changes.changes) }; record(c, a, actor, input, 'snapshot.retry', operationId, '', 0, result); return result; }); } function document<T>(a: ProgressAccess, scopeId: string, kind: string, id?: string): T[] { access(a); scoped(a.projectId, scopeId); const c = db()!; return ((id ? c.prepare('SELECT data FROM engineering_documents WHERE project_id=? AND scope_id=? AND kind=? AND id=?').all(a.projectId, scopeId, kind, id) : c.prepare('SELECT data FROM engineering_documents WHERE project_id=? AND scope_id=? AND kind=? ORDER BY id').all(a.projectId, scopeId, kind)) as JsonRow[]).map(r => JSON.parse(r.data)); }
 async function resources(a: ProgressAccess, scopeId: string) { access(a); const scope = scoped(a.projectId, scopeId), data = await options.registry.bundle(); access(a); check(data.fingerprint === scope.assetFingerprint, 'PROGRESS_MODEL_VERSION', '历史资源版本不可用', 409); return { resources: document<HologramResource>(a, scopeId, 'resource'), availableUnits: [...data.catalog.unitAssets.values()].map(u => ({ unitId: u.id, count: u.count, modelSha256: u.sha256, modelUrl: '/__engineering-components/' + u.path + '/model.glb', structureUrl: '/__engineering-components/' + u.path + '/structure.json' })) }; }
 async function saveDocument(a: ProgressAccess, raw: unknown, kind: 'resource' | 'config' | 'annotation') {
  access(a, kind === 'resource' ? 'admin' : 'field'); const input = contextInput(a, raw); fields(input, ['projectId', 'scopeId', 'assetFingerprint', 'idempotencyKey', 'expectedRevision', 'reason', ...(kind === 'resource' ? ['unitId'] : kind === 'config' ? ['resourceId', 'value'] : ['componentId', 'measurementKey', 'value'])]);
  const scope = scoped(a.projectId, key(input.scopeId)); check(fingerprint(input.assetFingerprint) === scope.assetFingerprint, 'PROGRESS_MODEL_VERSION', '模型版本不一致', 409); text(input.reason, '修改原因', 2000);
  const unit = kind === 'resource' ? await options.registry.unit(text(input.unitId, '单元编号')) : undefined;
  const componentId = kind === 'annotation' ? text(input.componentId, '构件编号', 2048) : undefined;
  if (componentId) check(catalogFor(scope).itemsById.get(componentId)?.kind === 'component', 'PROGRESS_MEMBER', '标注构件不在目录', 404);
  const measurementKey = kind === 'annotation' ? key(input.measurementKey, '量测编号') : undefined;
  const id = kind === 'resource' ? digest(scope.scopeId + '|resource|' + unit!.unitId) : kind === 'config' ? key(input.resourceId) : digest(scope.scopeId + '|' + componentId + '|' + measurementKey);
  return write(a, input, kind === 'resource' ? 'admin' : 'field', 'hologram.' + kind, (c, actor, operationId) => {
   const row = c.prepare('SELECT data FROM engineering_documents WHERE id=? AND project_id=? AND scope_id=? AND kind=?').get(id, a.projectId, scope.scopeId, kind) as JsonRow | undefined;
   const previous = row ? JSON.parse(row.data) : undefined; conflict(input.expectedRevision, previous?.revision ?? 0);
   const common = { projectId: a.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint, revision: (previous?.revision ?? 0) + 1, updatedAt: now(), updatedBy: actor.id };
   let value: HologramResource | HologramDisplayConfig | DimensionAnnotation;
   if (kind === 'resource') value = { ...common, resourceId: id, ...unit!, sourceModelRevision: scope.modelRevision };
   else if (kind === 'config') {
    const resourceRow = c.prepare("SELECT data FROM engineering_documents WHERE id=? AND project_id=? AND scope_id=? AND kind='resource'").get(id, a.projectId, scope.scopeId) as JsonRow | undefined;
    check(resourceRow, 'HOLOGRAM_RESOURCE', '请先登记资源', 404); const resource = JSON.parse(resourceRow.data) as HologramResource;
    const display = validateDisplay(input.value, catalogFor(scope));
    check((!display.componentId || resource.componentIds.includes(display.componentId)) && (display.hiddenComponentIds ?? []).every(id => resource.componentIds.includes(id)), 'HOLOGRAM_MEMBER', '展示配置含资源范围外构件');
    value = { ...common, resourceId: id, value: display };
   } else value = { ...common, annotationId: id, componentId: componentId!, measurementKey: measurementKey!, value: validateAnnotation(input.value, actor, scope, measurementKey!, previous?.value) };
   c.prepare('INSERT INTO engineering_documents VALUES(?,?,?,?,?) ON CONFLICT(id,kind) DO UPDATE SET data=excluded.data').run(id, a.projectId, scope.scopeId, kind, JSON.stringify(value));
   const result = { [kind === 'resource' ? 'resource' : kind === 'config' ? 'config' : 'annotation']: value, operationId }; record(c, a, actor, input, 'hologram.' + kind, operationId, scope.scopeId, scope.scopeRevision, result, previous ?? null); return result;
  }, async () => { await verify(scope); if (unit) { const latest = await options.registry.unit(unit.unitId); check(canonical(latest) === canonical(unit), 'PROGRESS_MODEL_VERSION', '排队期间资源发生变化', 409); } });
 }
 function audit(a: ProgressAccess, scopeId: string) { access(a); scoped(a.projectId, scopeId); return { audit: (db()!.prepare('SELECT recorded_at,actor_id,operation_id,data FROM progress_audit WHERE project_id=? AND scope_id=? ORDER BY seq DESC LIMIT 200').all(a.projectId, scopeId) as (JsonRow & Record<string, unknown>)[]).map(r => ({ recordedAt: r.recorded_at, actorId: r.actor_id, operationId: r.operation_id, ...JSON.parse(r.data) })) }; }
 const intervalMs = options.snapshotIntervalMs ?? 60000;
 const tick = () => { if (closed) return; try { runSnapshotJobs(); } catch { /* New-schema failure cannot stop legacy services; module APIs report it. */ } };
 const timer = intervalMs > 0 ? setInterval(tick, intervalMs) : undefined; timer?.unref();
 if (intervalMs > 0) queueMicrotask(tick);
 return { scopes, register, state, catalog, set, snapshots, snapshot, history, operation, jobs, retryJobs, resources, saveDocument, document, audit, runSnapshotJobs, databasePath, close() { if (closed) return; closed = true; if (timer) clearInterval(timer); connection?.close(); } };
}