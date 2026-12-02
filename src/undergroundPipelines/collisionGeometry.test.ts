import assert from 'node:assert/strict';
import test from 'node:test';
import { detectPipelineCollisions, inspectPipelineCollisionInput, pipelineRangeInLocal, pipelineSegmentBoxDistance } from './collisionGeometry.ts';
import type { PipelineCollisionBox, PipelineCollisionInput, PipelineCollisionPoint, PipelineCollisionSegment, PipelineCollisionSource } from './collisionTypes.ts';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const box = (bounds = [-1, -1, -1, 1, 1, 1], boxToWorld = [...identity]): PipelineCollisionBox => ({ id: 'range-1', bounds, boxToWorld });
const source = (...boxes: PipelineCollisionBox[]): PipelineCollisionSource => ({ id: 'model', name: '模型范围', boxes });
const segment = (a: PipelineCollisionPoint = [-3, 0, 0], b: PipelineCollisionPoint = [3, 0, 0], radius = .1, id = 'route'): PipelineCollisionSegment => ({ id, a, b, radius });
const input = (s = source(box()), route = segment()): PipelineCollisionInput => ({ sources: [s], segments: [route], worldToLocal: [...identity] });

test('continuous capsule crosses a thin range between distant endpoints and reports only suspected range overlap', () => {
  const r = detectPipelineCollisions(input(source(box([0, -2, -2, 0, 2, 2])), segment([-100, 0, 0], [100, 0, 0], .001)));
  assert.equal(r.verdict, 'collision'); assert.equal(r.status, 'complete'); assert.equal(r.hits[0].geometryMode, 'model-range');
  assert.equal(r.hits[0].relation, 'range-overlap'); assert.equal(r.hits[0].distanceMeters, 0); assert.deepEqual(r.hits[0].pointOnObstacle, [0, 0, 0]);
});

test('parallel tangency, real gap, rounded ends and zero-length spherical joints respect the metre radius', () => {
  const tangent = detectPipelineCollisions(input(source(box()), segment([-3, 1.25, 0], [3, 1.25, 0], .25)));
  assert.equal(tangent.status, 'complete'); assert.equal(tangent.verdict, 'collision'); assert.equal(tangent.hits[0].distanceMeters, .25);
  assert.equal(detectPipelineCollisions(input(source(box()), segment([-3, 1.250001, 0], [3, 1.250001, 0], .25))).verdict, 'clear');
  assert.equal(detectPipelineCollisions(input(source(box()), segment([1.2, 0, 0], [3, 0, 0], .25))).verdict, 'collision');
  assert.equal(detectPipelineCollisions(input(source(box()), segment([1.2, 0, 0], [1.2, 0, 0], .25))).verdict, 'collision');
});

test('overlapping segment bounding boxes do not replace segment-to-box Euclidean distance', () => {
  const route = segment([-.1, 1.2, 1.2], [.1, 1.2, 1.2], .25);
  const r = detectPipelineCollisions(input(source(box()), route));
  assert.equal(r.verdict, 'clear'); assert.equal(r.hits.length, 0);
  assert.ok(Math.abs(pipelineSegmentBoxDistance(route.a, route.b, [-1, -1, -1, 1, 1, 1]).distanceSquared - .08) < 1e-14);
});

test('inside a conservative model range is suspected overlap without asserting that the range is filled material', () => {
  const r = detectPipelineCollisions(input(source(box([-5, -5, -5, 5, 5, 5])), segment([-1, .1, .2], [1, .1, .2])));
  assert.equal(r.status, 'complete'); assert.equal(r.hits[0].relation, 'range-overlap'); assert.equal(r.hits[0].geometryMode, 'model-range');
  assert.equal(r.hits[0].distanceMeters, 0);
});

test('separate source ranges keep their gap; one model is checked once despite several ranges', () => {
  const s = source(box([-2, -2, -2, 2, 2, -1]), box([-2, -2, 1, 2, 2, 2]));
  const r = detectPipelineCollisions(input(s, segment([-1, .2, 0], [1, .2, 0], .1)));
  assert.equal(r.status, 'complete'); assert.equal(r.verdict, 'clear'); assert.equal(r.checkedTargets, 1); assert.equal(r.stats.sourceBoxes, 2);
});

test('ECEF placement, rotation, reflection, shear and nonuniform scale transform all corners, never radius', () => {
  const transform = [0, -2, 0, 0, -3, 0, 0, 0, .2, 0, .5, 0, 6_000_000, 200, 400, 1];
  const i = input(source(box([-1, -1, -1, 1, 1, 1], transform)), segment([-4, 2.25, 0], [4, 2.25, 0], .25));
  i.worldToLocal = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -6_000_000, -200, -400, 1];
  assert.deepEqual(pipelineRangeInLocal([-1, -1, -1, 1, 1, 1], transform, i.worldToLocal), [-3.2, -2, -.5, 3.2, 2, .5]);
  assert.equal(detectPipelineCollisions(i).verdict, 'collision');
  i.segments[0].a[1] += .000001; i.segments[0].b[1] += .000001;
  assert.equal(detectPipelineCollisions(i).verdict, 'clear');
});

test('rotated ranges deliberately retain conservative ENU-envelope corners and original metadata', () => {
  const c = Math.sqrt(.5), i = input(source(box([-2, -.1, -.1, 2, .1, .1], [c, c, 0, 0, -c, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])), segment([1.4, -1.4, 0], [1.4, -1.4, 0], .01));
  const before = structuredClone(i), r = detectPipelineCollisions(i);
  assert.equal(r.verdict, 'collision'); assert.equal(r.hits[0].geometryMode, 'model-range'); assert.deepEqual(i, before);
});

test('whole-model fallback warnings do not pretend that metadata is missing', () => {
  const s = source(box()); s.precision = 'model-bounds'; s.warnings = ['节点缺少 min/max，使用整体范围。'];
  const r = detectPipelineCollisions(input(s, segment([10, 0, 0], [11, 0, 0])));
  assert.equal(r.verdict, 'clear'); assert.equal(r.unresolved.length, 0); assert.deepEqual(r.warnings, [{ sourceId: s.id, reason: s.warnings[0] }]);
});

test('empty scope, missing models, empty or malformed ranges and nonmetric frames never produce clear', () => {
  const i = input(source(box()), segment([10, 0, 0], [11, 0, 0])); i.totalTargets = 2;
  assert.equal(detectPipelineCollisions(i).verdict, 'unknown');
  i.unresolved = [{ sourceId: 'loading', reason: '模型尚未就绪' }]; assert.equal(detectPipelineCollisions(i).status, 'partial');
  assert.equal(detectPipelineCollisions({ ...i, sources: [], unresolved: [], totalTargets: 0 }).verdict, 'unknown');
  assert.equal(detectPipelineCollisions(input(source())).verdict, 'unknown');
  for (const b of [box([1, 0, 0, -1, 1, 1]), box([0, 0, 0, NaN, 1, 1]), box(undefined, Array(16).fill(0))]) assert.equal(detectPipelineCollisions(input(source(b))).verdict, 'unknown');
  const invalid = input(); invalid.worldToLocal = [2, ...identity.slice(1)]; assert.equal(detectPipelineCollisions(invalid).status, 'failed');
});

test('one invalid source does not erase another proven suspected hit', () => {
  const i = input(), broken = source(box(undefined, Array(16).fill(0))); broken.id = 'broken'; i.sources.push(broken);
  const r = detectPipelineCollisions(i); assert.equal(r.verdict, 'collision'); assert.equal(r.status, 'partial'); assert.equal(r.checkedTargets, 1); assert.equal(r.unresolved[0].sourceId, 'broken');
});

test('box, memory, pair and result limits explicitly retain incomplete semantics and any established hits', () => {
  for (const limits of [{ maxBoxes: 1 }, { maxInputBytes: 1 }, { maxEstimatedBytes: 1 }, { maxChecks: 1 }]) {
    const i = input(source(box([10, 10, 10, 11, 11, 11]), box([20, 20, 20, 21, 21, 21]))); i.limits = limits;
    const r = detectPipelineCollisions(i); assert.equal(r.verdict, 'unknown'); assert.notEqual(r.status, 'complete'); assert.ok(r.unresolved.length);
  }
  const i = input(); i.segments.push(segment([-3, .5, 0], [3, .5, 0], .1, 'second')); i.limits = { maxHits: 1 };
  const r = detectPipelineCollisions(i); assert.equal(r.status, 'partial'); assert.equal(r.verdict, 'collision'); assert.equal(r.hits.length, 1);
});

test('cancellation and deadlines while transforming or querying never publish complete', () => {
  assert.equal(detectPipelineCollisions(input(), { shouldAbort: () => true }).status, 'cancelled');
  let stop = false; const r = detectPipelineCollisions(input(), { shouldAbort: () => stop, onProgress: () => { stop = true; } }); assert.equal(r.status, 'cancelled');
  const timed = detectPipelineCollisions({ ...input(), limits: { timeoutMs: 1 } }, { onProgress: () => { const deadline = performance.now() + 3; while (performance.now() < deadline) { /* bounded test delay */ } } });
  assert.notEqual(timed.status, 'complete'); assert.equal(timed.verdict, 'unknown');
});

test('model triangle counts are irrelevant: 20,000 bounded metadata boxes run without any geometry payload', () => {
  const boxes = Array.from({ length: 20_000 }, (_, n) => box([n + 10, 10, 10, n + 11, 11, 11]));
  const i = input(source(...boxes)), inspected = inspectPipelineCollisionInput(i), r = detectPipelineCollisions(i);
  assert.equal(inspected.sourceBoxes, 20_000); assert.ok(inspected.inputBytes < 8 * 1024 * 1024); assert.equal(r.verdict, 'clear'); assert.equal(r.stats.testedBoxes, 20_000);
});

test('continuous distance agrees with an independent convex scalar minimization across 300 random ranges', () => {
  let seed = 4819; const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 * 20 - 10; };
  const point = (): PipelineCollisionPoint => [random(), random(), random()];
  for (let n = 0; n < 300; n++) {
    const a = point(), b = point(), u = point(), v = point(), bounds = [...u.map((x, k) => Math.min(x, v[k])), ...u.map((x, k) => Math.max(x, v[k]))];
    const f = (t: number) => a.reduce((sum, value, k) => { const p = value + (b[k] - value) * t, nearest = Math.max(bounds[k], Math.min(bounds[k + 3], p)); return sum + (p - nearest) ** 2; }, 0);
    let lo = 0, hi = 1; for (let j = 0; j < 110; j++) { const x = lo + (hi - lo) / 3, y = hi - (hi - lo) / 3; if (f(x) <= f(y)) hi = y; else lo = x; }
    const reference = Math.min(f(0), f(1), f((lo + hi) / 2)), actual = pipelineSegmentBoxDistance(a, b, bounds);
    assert.ok(Math.abs(actual.distanceSquared - reference) <= Math.max(1, reference) * 1e-10, JSON.stringify({ n, actual, reference }));
    assert.ok(actual.segment.every(Number.isFinite) && actual.box.every((x, k) => x >= bounds[k] && x <= bounds[k + 3]));
  }
});
