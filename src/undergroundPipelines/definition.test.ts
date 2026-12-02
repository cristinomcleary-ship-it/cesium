import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPipelinePlan, validatePipelineList, validatePipelinePlan } from './definition.ts';
import { PIPELINE_LIMITS, type PipelineDraft } from './types.ts';
import { Cartesian3 } from 'cesium';

export function pipelineDraft(): PipelineDraft {
  return { name: 'Synthetic pipe', diameterMm: 1000, coverDepth: 2, color: '#00ccee',
    source: { fileName: 'synthetic.dxf', sha256: 'a'.repeat(64), parserVersion: 1, feature: { id: 'cad-1', layer: 'PIPE', sourceType: 'LINE', closed: false, points: [{ x: 0, y: 0 }, { x: 35, y: 0 }] } },
    coordinates: { mode: 'local', referenceX: 0, referenceY: 0, longitude: 120, latitude: 30, rotation: 0, unit: 'm', axisOrder: 'eastNorth' },
    reference: { modelId: 'synthetic-photo', modelName: 'Synthetic photo', longitude: 120, latitude: 30, height: 20, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], pickedAt: '2026-12-02T00:00:00.000Z' } };
}
const build = (draft = pipelineDraft()) => buildPipelinePlan(draft, { id: 'pipe-1', projectId: 'safety:project', revision: 1 });

test('crown cover and diameter yield an independent fixed ellipsoidal centerline, keeping the complete source', () => {
  const draft = pipelineDraft(), before = structuredClone(draft), plan = build(draft);
  assert.equal(plan.path.length, 5); assert.ok(plan.path.every(p => p.height === 17.5));
  assert.deepEqual(plan.source, draft.source); assert.deepEqual(draft, before); assert.deepEqual(validatePipelinePlan(plan), plan);
  assert.ok(Math.abs(plan.path[0].longitude - 120) < 1e-10 && Math.abs(plan.path[0].latitude - 30) < 1e-10); assert.equal(plan.path[0].height, 17.5);
  assert.ok(plan.path.at(-1)!.longitude > 120); assert.equal(plan.source.feature.points.length, 2);
});
test('millimetres, swapped axes and rotation preserve the explicit source grid', () => {
  const draft = pipelineDraft(); draft.source!.feature.points = [{ x: 1000, y: 2000 }, { x: 1000, y: 37000 }];
  draft.coordinates = { mode: 'local', referenceX: 1000, referenceY: 2000, longitude: 120, latitude: 30, rotation: 90, unit: 'mm', axisOrder: 'northEast' };
  const plan = build(draft); assert.equal(plan.path.length, 5); assert.ok(plan.path.at(-1)!.latitude > 30); assert.ok(Math.abs(plan.path.at(-1)!.longitude - 120) < 1e-8);
});
test('geographic source and closed polyline retain every corner and closing edge', () => {
  const draft = pipelineDraft(); draft.coordinates = { mode: 'geographic', axisOrder: 'eastNorth' };
  draft.source!.feature = { id: 'ring', layer: 'PIPE', sourceType: 'LWPOLYLINE', closed: true, points: [{ x: 120, y: 30 }, { x: 120.0001, y: 30 }, { x: 120.0001, y: 30.0001 }] };
  const plan = build(draft); assert.deepEqual(plan.path.at(-1), plan.path[0]); assert.ok(plan.path.some(p => Math.abs(p.longitude - 120.0001) < 1e-10 && Math.abs(p.latitude - 30) < 1e-10));
});
test('Gauss Kruger accepts explicit zone-prefixed metre coordinates', () => {
  const draft = pipelineDraft(); draft.coordinates = { mode: 'gaussKruger', centralMeridian: 120, hasZonePrefix: true, zoneNumber: 40, bandWidth: 3, unit: 'm', axisOrder: 'eastNorth' };
  draft.source!.feature.points = [{ x: 40500000, y: 3320113.4 }, { x: 40500030, y: 3320113.4 }];
  const plan = build(draft); assert.ok(Math.abs(plan.path[0].longitude - 120) < 1e-6); assert.ok(plan.path[0].latitude > 29.9 && plan.path[0].latitude < 30.1);
});
test('actual scene segments are at most 10 m even when high elevation changes projection scale', () => {
  const draft = pipelineDraft(); draft.reference!.height = 90000; draft.source!.feature.points[1].x = 100;
  const saved = build(draft);
  for (let i = 1; i < saved.path.length; i++) {
    const a = saved.path[i - 1], b = saved.path[i];
    assert.ok(Cartesian3.distance(Cartesian3.fromDegrees(a.longitude, a.latitude, a.height), Cartesian3.fromDegrees(b.longitude, b.latitude, b.height)) <= 10 + 1e-7);
  }
});
test('aggregate point budget rejects an otherwise valid collection without truncating any route', () => {
  const draft = pipelineDraft(); draft.source!.feature.points[1].x = 19000; const saved = build(draft);
  const count = Math.floor(PIPELINE_LIMITS.totalPathPoints / saved.path.length) + 1;
  const plans = Array.from({ length: count }, (_, i) => ({ ...saved, id: `pipe-${i}` }));
  assert.throws(() => validatePipelineList({ version: 1, projectId: 'safety:project', plans }), /累计路径点数/);
  assert.equal(plans.length, count); assert.equal(plans.at(-1)!.path.length, saved.path.length);
});
for (const [name, mutate] of [
  ['missing source', (d: PipelineDraft) => { d.source = undefined; }],
  ['diameter zero', (d: PipelineDraft) => { d.diameterMm = 0; }],
  ['negative cover', (d: PipelineDraft) => { d.coverDepth = -1; }],
  ['non-finite reference', (d: PipelineDraft) => { d.reference!.height = NaN; }],
  ['unsupported spline', (d: PipelineDraft) => { d.source!.feature.sourceType = 'SPLINE'; }],
  ['degenerate segment', (d: PipelineDraft) => { d.source!.feature.points[1] = { x: 0, y: 0 }; }],
  ['incomplete middle point', (d: PipelineDraft) => { d.source!.feature.points.splice(1, 0, { x: NaN, y: 0 }); }],
  ['source budget', (d: PipelineDraft) => { d.source!.feature.points = Array.from({ length: PIPELINE_LIMITS.sourcePoints + 1 }, (_, x) => ({ x, y: 0 })); }],
  ['length budget', (d: PipelineDraft) => { d.source!.feature.points[1].x = PIPELINE_LIMITS.maxLengthMeters + 1; }],
  ['path budget without truncation', (d: PipelineDraft) => { d.source!.feature.points = Array.from({ length: 2048 }, (_, x) => ({ x: x * 9.9, y: x % 2 ? 2 : 0 })); }],
] as const) test(`invalid ${name} fails before replacing a plan`, () => { const d = pipelineDraft(); mutate(d); assert.throws(() => build(d)); });
test('stored path cannot drift from source geometry or prescribed burial height', () => {
  const plan = build(); plan.path[1].height += 1; assert.throws(() => validatePipelinePlan(plan), /不一致/);
  const other = build(); other.path.pop(); assert.throws(() => validatePipelinePlan(other), /不一致/);
});
test('future schemas, unrecognized keys, duplicate IDs and unsupported projects fail closed', () => {
  const plan = build(); assert.throws(() => validatePipelinePlan({ ...plan, version: 2 })); assert.throws(() => validatePipelinePlan({ ...plan, secret: true }));
  assert.throws(() => buildPipelinePlan(pipelineDraft(), { id: '../escape', projectId: 'safety:project', revision: 1 }));
  assert.throws(() => buildPipelinePlan(pipelineDraft(), { id: 'ok', projectId: 'other', revision: 1 }));
  assert.throws(() => validatePipelineList({ version: 1, projectId: 'safety:project', plans: [plan, plan] }));
  assert.deepEqual(validatePipelineList({ version: 1, projectId: 'safety:project', plans: [] }).plans, []);
});
