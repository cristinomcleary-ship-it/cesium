import test from 'node:test';
import assert from 'node:assert/strict';
import { ConstructionProgressApi, ProgressApiError } from './api.ts';
import type { ProgressCommandResponse, ProgressCorrectionRequest, SetProgressRequest } from './types.ts';
import { progressFixture } from '../../server/engineeringProgress/fixture.ts';

const request: SetProgressRequest = { projectId: 'project-test', scopeId: 'scope-test', assetFingerprint: 'a'.repeat(64), idempotencyKey: 'retained-receipt-key', expectedScopeRevision: 3, type: 'componentProgress.set', selector: { kind: 'components', ids: ['component-test'] }, status: 'completed' };
const validResult: ProgressCommandResponse = {
 operationId: 'saved-once', scopeRevision: 4, changedCount: 1, noOp: false,
 state: {
  scope: { scopeId: request.scopeId, projectId: request.projectId, canonicalLibraryRecordId: 'library-test', assetFingerprint: request.assetFingerprint,
   modelRevision: 'synthetic-v1', catalogSha256: 'b'.repeat(64), modelSha256: 'c'.repeat(64), indexSha256: 'd'.repeat(64), orderFingerprint: 'order-test', memberDigest: 'members-test',
   componentCount: 1, referenceCount: 0, timezone: 'Asia/Shanghai', registeredAt: '2026-11-01T00:00:00.000Z', coverageStartDate: '2026-11-01', scopeRevision: 4 },
  components: [{ componentId: 'component-test', status: 'completed', revision: 1, source: 'event' }], counts: { pending: 0, inProgress: 0, completed: 1, total: 1 },
 },
};
test('POST sends exact replayable idempotency body with same-origin credentials and marker', async t => {
 const calls: { url: string; init?: RequestInit }[] = [];
 t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(validResult), { status: 200 }); });
 const api = new ConstructionProgressApi(request.projectId);
 await api.set(request); await api.set(request);
 assert.equal(calls[0].url, '/__management/engineering-progress/commands?projectId=project-test');
 assert.equal(calls[0].init?.body, calls[1].init?.body);
 assert.equal(JSON.parse(String(calls[1].init?.body)).idempotencyKey, request.idempotencyKey);
 assert.equal(calls[0].init?.credentials, 'same-origin'); assert.equal(calls[0].init?.cache, 'no-store');
 assert.equal((calls[0].init?.headers as Record<string,string>)['X-Cesium-Library'], '1');
});
test('a truncated successful 200 response remains distinguishable from a definitive client rejection', async t => {
 t.mock.method(globalThis, 'fetch', async () => new Response('{"operationId":', { status: 200 }));
 await assert.rejects(new ConstructionProgressApi(request.projectId).set(request), (error: unknown) => error instanceof ProgressApiError && error.status === 200 && /无效响应/.test(error.message));
 assert.equal(request.idempotencyKey, 'retained-receipt-key');
});
test('transport interruption and abort preserve their uncertain outcome and abort identity', async t => {
 const disconnected = new TypeError('connection lost after sending body');
 t.mock.method(globalThis, 'fetch', async () => { throw disconnected; });
 await assert.rejects(new ConstructionProgressApi(request.projectId).set(request), error => error === disconnected);
 const aborted = new DOMException('Response interrupted', 'AbortError');
 t.mock.method(globalThis, 'fetch', async () => { throw aborted; });
 await assert.rejects(new ConstructionProgressApi(request.projectId).set(request), error => error === aborted);
});
test('400, 401 and 403 retain authoritative status and server error details', async t => {
 for (const status of [400, 401, 403]) {
  const detail = { error: 'FORBIDDEN', message: '权限已撤销' };
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(detail), { status }));
  await assert.rejects(new ConstructionProgressApi(request.projectId).set(request), (error: unknown) => {
   assert.ok(error instanceof ProgressApiError); assert.equal(error.status, status); assert.equal(error.message, detail.message); assert.deepEqual(error.details, detail); return true;
  });
 }
});
test('server failures retain 5xx even when response JSON is unreadable', async t => {
 t.mock.method(globalThis, 'fetch', async () => new Response('temporarily unavailable', { status: 503 }));
 await assert.rejects(new ConstructionProgressApi(request.projectId).set(request), (error: unknown) => error instanceof ProgressApiError && error.status === 503);
});


test('snapshot-job retry preserves its exact body and key after response loss and uses the authenticated route', async t => {
 const calls: { url: string; init?: RequestInit }[] = [];
 const interrupted = new TypeError('retry response lost after submission');
 const result = { operationId: 'retry-saved-once', retried: 1 };
 t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
  calls.push({ url, init });
  if (calls.length === 1) throw interrupted;
  return new Response(JSON.stringify(init?.method === 'POST' ? result : { jobs: [] }), { status: 200 });
 });
 const api = new ConstructionProgressApi('project-test'), reason = 'Resolved snapshot fault', key = 'retry-same-receipt';
 const controller = new AbortController();
 await assert.rejects(api.retrySnapshotJobs(reason, key, controller.signal), error => error === interrupted);
 assert.deepEqual(await api.retrySnapshotJobs(reason, key, controller.signal), result);
 assert.equal(calls[0].url, '/__management/engineering-progress/snapshot-jobs/retry?projectId=project-test');
 assert.equal(calls[1].url, calls[0].url); assert.equal(calls[1].init?.body, calls[0].init?.body);
 assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { projectId: 'project-test', reason, idempotencyKey: key });
 assert.equal(calls[1].init?.credentials, 'same-origin'); assert.equal(calls[1].init?.signal, controller.signal);
 assert.equal((calls[1].init?.headers as Record<string,string>)['X-Cesium-Library'], '1');
 assert.deepEqual(await api.snapshotJobs(), { jobs: [] });
 assert.equal(calls[2].url, '/__management/engineering-progress/snapshot-jobs?projectId=project-test'); assert.equal(calls[2].init?.method, 'GET');
});
test('set and correct reject structurally incomplete successful JSON as an uncertain 200 result', async t => {
 const { type: _type, ...base } = request;
 const correction: ProgressCorrectionRequest = { ...base, effectiveDate: '2026-11-01', expectedSnapshotRevision: 1, reason: 'Synthetic correction' };
 const api = new ConstructionProgressApi(request.projectId); let payload: unknown = validResult;
 t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(payload), { status: 200 }));
 const malformed = [null, [], {}, { operationId: 'saved-once' }, { ...validResult, operationId: '' }, { ...validResult, noOp: undefined },
  { ...validResult, state: {} }, { ...validResult, state: { ...validResult.state, scope: {} } },
  { ...validResult, state: { ...validResult.state, components: {} } }, { ...validResult, state: { ...validResult.state, components: [null] } },
  { ...validResult, state: { ...validResult.state, counts: {} } }, { ...validResult, state: { ...validResult.state, scope: { ...validResult.state.scope, scopeId: 'other-scope' } } },
  { ...validResult, state: { ...validResult.state, counts: { pending: 0, inProgress: 0, completed: 2, total: 1 } } },
 ];
 const before = JSON.stringify({ request, correction });
 for (payload of malformed) for (const send of [() => api.set(request), () => api.correct(correction)]) {
  await assert.rejects(send(), (error: unknown) => error instanceof ProgressApiError && error.status === 200 && /无效响应/.test(error.message));
 }
 payload = validResult; assert.deepEqual(await api.set(request), validResult); assert.deepEqual(await api.correct(correction), validResult);
 assert.equal(JSON.stringify({ request, correction }), before, 'Response validation must not mutate the replayable request');
});

test('a committed service write followed by 200 empty JSON can be retried with the same body and exactly one event', async t => {
 const f = await progressFixture(t), { scope } = await f.register();
 const body: SetProgressRequest = { ...request, projectId: scope.projectId, scopeId: scope.scopeId, assetFingerprint: scope.assetFingerprint,
  expectedScopeRevision: scope.scopeRevision, selector: { kind: 'components', ids: ['c0'] } };
 const api = new ConstructionProgressApi(scope.projectId), sent: string[] = [], committed: ProgressCommandResponse[] = [];
 t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
  sent.push(String(init?.body)); const result = await f.store.set(f.access, JSON.parse(sent.at(-1)!)); committed.push(result);
  return new Response(JSON.stringify(committed.length === 1 ? {} : result), { status: 200 });
 });
 const original = JSON.stringify(body);
 await assert.rejects(api.set(body), (error: unknown) => error instanceof ProgressApiError && error.status === 200);
 assert.equal(f.store.state(f.access, scope.scopeId).counts.completed, 1);
 const retried = await api.set(body); assert.deepEqual(retried, committed[0]); assert.deepEqual(committed[1], committed[0]);
 assert.deepEqual(sent, [original, original]); assert.equal(JSON.stringify(body), original);
 assert.equal(f.store.history(f.access, { scopeId: scope.scopeId }).events.length, 1); assert.equal(retried.scopeRevision, scope.scopeRevision + 1);
});