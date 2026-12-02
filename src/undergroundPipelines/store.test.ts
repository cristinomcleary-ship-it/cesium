import test from 'node:test';
import assert from 'node:assert/strict';
import { PipelineRequestError, PipelineStore } from './store.ts';
import { buildPipelinePlan } from './definition.ts';

function plan() {
  return buildPipelinePlan({ name: 'Synthetic', diameterMm: 200, coverDepth: 1, color: '#ffffff',
    source: { fileName: 'test.dxf', sha256: 'c'.repeat(64), parserVersion: 1, feature: { id: 'line', sourceType: 'LINE', layer: '0', closed: false, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] } },
    coordinates: { mode: 'local', unit: 'm', referenceX: 0, referenceY: 0, longitude: 120, latitude: 30, rotation: 0, axisOrder: 'eastNorth' },
    reference: { modelId: 'photo', modelName: 'photo', longitude: 120, latitude: 30, height: 10, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], pickedAt: '2026-12-02T00:00:00.000Z' },
  }, { id: 'pipe', projectId: 'safety:project', revision: 1 });
}
test('client validates restored records and forwards cancellation without cache or identity headers', async () => {
  const saved = plan(), controller = new AbortController(); let requests = 0;
  const store = new PipelineStore(async (url, init) => {
    requests++; assert.equal(url, '/__underground-pipelines?projectId=safety%3Aproject'); assert.equal(init?.signal, controller.signal); assert.equal(init?.cache, 'no-store'); assert.deepEqual(init?.headers, { 'X-Cesium-Library': '1' });
    return Response.json({ version: 1, projectId: 'safety:project', plans: [saved] });
  });
  assert.deepEqual((await store.list('safety:project', controller.signal)).plans, [saved]);
  await assert.rejects(store.list('other')); assert.equal(requests, 1);
});
test('409 retains caller geometry and exposes only a validated current revision', async () => {
  const draft = plan(), before = structuredClone(draft), current = { ...draft, revision: 2 };
  const store = new PipelineStore(async (_url, init) => {
    const sent = JSON.parse(String(init?.body)); assert.equal(sent.expectedRevision, 0); assert.equal(sent.operation, 'upsert'); assert.equal(sent.plan.revision, 1);
    return Response.json({ error: 'Conflict', current }, { status: 409 });
  });
  await assert.rejects(store.upsert('safety:project', draft, 0), (error: unknown) => error instanceof PipelineRequestError && error.status === 409 && error.current?.revision === 2);
  assert.deepEqual(draft, before);
});
test('invalid successful payloads and an unconfirmed deletion never report success', async () => {
  const store = new PipelineStore(async () => Response.json({ version: 2, projectId: 'safety:project', plans: [] }));
  await assert.rejects(store.list('safety:project')); await assert.rejects(store.upsert('safety:project', plan(), 0)); await assert.rejects(store.remove('safety:project', 'pipe', 1));
  const removed = new PipelineStore(async (_url, init) => { assert.deepEqual(JSON.parse(String(init?.body)), { operation: 'delete', projectId: 'safety:project', id: 'pipe', expectedRevision: 1 }); return Response.json({ ok: true }); });
  await removed.remove('safety:project', 'pipe', 1);
});
