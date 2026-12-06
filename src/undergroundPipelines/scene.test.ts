import test from 'node:test';
import assert from 'node:assert/strict';
import { BoundingSphere, Cartesian3, GeometryInstance, Matrix4, Primitive, PrimitiveCollection, type Viewer } from 'cesium';
import { buildPipelinePlan } from './definition.ts';
import { PipelineScene, PIPELINE_RENDER_VERTEX_LIMIT, pipelineVertexEstimate, preparePipelineNode, type PipelineSceneNode } from './scene.ts';
import type { PipelinePlan } from './types.ts';

function plan(id = 'synthetic-pipe'): PipelinePlan {
  return buildPipelinePlan({ name: 'Synthetic pipe', diameterMm: 1000, coverDepth: 2, color: '#00ccee',
    source: { fileName: 'synthetic.dxf', sha256: 'a'.repeat(64), parserVersion: 1,
      feature: { id: 'route', layer: 'PIPE', sourceType: 'LWPOLYLINE', closed: false,
        points: [{ x: 0, y: 0 }, { x: 7, y: 0 }, { x: 7, y: 5 }, { x: 1, y: 5 }] } },
    coordinates: { mode: 'local', referenceX: 0, referenceY: 0, longitude: 120, latitude: 30, rotation: 0, unit: 'm', axisOrder: 'eastNorth' },
    reference: { modelId: 'synthetic-photo', modelName: 'Synthetic photo', longitude: 120, latitude: 30, height: 20,
      transform: Matrix4.toArray(Matrix4.IDENTITY), pickedAt: '2026-12-02T00:00:00.000Z' },
  }, { id, projectId: 'safety:project', revision: 1 });
}
function harness() {
  const primitives = new PrimitiveCollection(), unrelated = primitives.add(new Primitive());
  let renders = 0;
  const viewer = { scene: { primitives, requestRender: () => { renders++; } }, camera: { flyToBoundingSphere: () => undefined } } as unknown as Viewer;
  return { viewer, primitives, unrelated, scene: new PipelineScene(viewer), get renders() { return renders; } };
}
function segmentDistance(point: Cartesian3, a: Cartesian3, b: Cartesian3): number {
  const axis = Cartesian3.subtract(b, a, new Cartesian3());
  const t = Math.max(0, Math.min(1, Cartesian3.dot(Cartesian3.subtract(point, a, new Cartesian3()), axis) / Cartesian3.magnitudeSquared(axis)));
  return Cartesian3.distance(point, Cartesian3.add(a, Cartesian3.multiplyByScalar(axis, t, axis), new Cartesian3()));
}

test('mesh follows every route corner with the prescribed pipe radius and crown elevation', async () => {
  const saved = plan(), node = await preparePipelineNode(saved, saved.id);
  try {
    const geometry = (node.primitive.geometryInstances as GeometryInstance).geometry;
    const values = geometry.attributes.position!.values, normals = geometry.attributes.normal!.values;
    const inverse = Matrix4.inverseTransformation(node.primitive.modelMatrix, new Matrix4());
    const route = saved.path.map(p => Matrix4.multiplyByPoint(inverse, Cartesian3.fromDegrees(p.longitude, p.latitude, p.height), new Cartesian3()));
    const vertices: Cartesian3[] = [];
    for (let index = 0; index < values.length; index += 3) {
      const vertex = new Cartesian3(values[index], values[index + 1], values[index + 2]); vertices.push(vertex);
      const distance = Math.min(...route.slice(1).map((end, i) => segmentDistance(vertex, route[i], end)));
      assert.ok(distance <= 0.5 + 1e-8, `vertex outside the capsule envelope: ${distance}`);
      assert.ok(Math.abs(Cartesian3.magnitude(new Cartesian3(normals[index], normals[index + 1], normals[index + 2])) - 1) < 1e-6);
      assert.ok(Cartesian3.distance(vertex, geometry.boundingSphere!.center) <= geometry.boundingSphere!.radius + 1e-8);
      const world = Matrix4.multiplyByPoint(node.primitive.modelMatrix, vertex, new Cartesian3());
      assert.ok(Cartesian3.distance(world, node.bounds.center) <= node.bounds.radius + 1e-7);
    }
    for (const center of route) for (const axis of [Cartesian3.UNIT_X, Cartesian3.UNIT_Y, Cartesian3.UNIT_Z]) for (const sign of [-1, 1]) {
      const expected = Cartesian3.add(center, Cartesian3.multiplyByScalar(axis, sign * 0.5, new Cartesian3()), new Cartesian3());
      assert.ok(vertices.some(vertex => Cartesian3.distance(vertex, expected) < 1e-8), 'a route junction must retain its full radius');
    }
    assert.ok(saved.path.every(p => p.height + saved.diameterMm / 2000 === saved.reference.height - saved.coverDepth));
    assert.equal(node.vertices, values.length / 3);
    assert.equal(node.vertices, pipelineVertexEstimate(saved.path.length));
    assert.ok(geometry.indices!.length > 0 && geometry.indices!.length % 3 === 0);
    assert.ok(Array.from(geometry.indices!).every(index => index >= 0 && index < node.vertices));
  } finally { node.primitive.destroy(); }
});

test('doubling diameter doubles the actual end-cap radius without moving the centerline', async () => {
  const saved = plan(), larger = { ...saved, diameterMm: 2000 };
  const first = await preparePipelineNode(saved, saved.id), second = await preparePipelineNode(larger, 'larger');
  try {
    assert.deepEqual(Matrix4.toArray(first.primitive.modelMatrix), Matrix4.toArray(second.primitive.modelMatrix));
    assert.ok(Cartesian3.equalsEpsilon(first.bounds.center, second.bounds.center, 1e-12));
    assert.ok(Math.abs(second.bounds.radius - first.bounds.radius - 0.5) < 1e-9);
    for (const [node, radius] of [[first, 0.5], [second, 1]] as const) {
      const values = (node.primitive.geometryInstances as GeometryInstance).geometry.attributes.position!.values;
      assert.ok(Math.abs(Cartesian3.magnitude(new Cartesian3(values[0], values[1], values[2])) - radius) < 1e-8);
    }
  } finally { first.primitive.destroy(); second.primitive.destroy(); }
});

test('cancellation, coincident points and excessive geometry fail before publishing a primitive', async () => {
  const saved = plan(), before = structuredClone(saved), cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(preparePipelineNode(saved, saved.id, cancelled.signal), { name: 'AbortError' });
  await assert.rejects(preparePipelineNode({ ...saved, path: [saved.path[0], saved.path[0]] }, saved.id), /重合点/);
  const oversized = { ...saved, path: Array.from({ length: 10000 }, () => saved.path[0]) };
  await assert.rejects(preparePipelineNode(oversized, saved.id), /顶点预算/);
  const midTask = new AbortController(), pending = preparePipelineNode(saved, saved.id, midTask.signal); midTask.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(saved, before);
});

test('visibility and nested external suspensions restore only owned pipe primitives', async () => {
  const h = harness(), a = await preparePipelineNode(plan('a'), 'a'), b = await preparePipelineNode(plan('b'), 'b');
  try {
    h.scene.put(a); h.scene.put(b); h.scene.setVisible('b', false);
    const releaseA = h.scene.suspend(), releaseB = h.scene.suspend();
    assert.equal(a.primitive.show, false); assert.equal(b.primitive.show, false);
    h.scene.setVisible('a', true); releaseA(); releaseA(); assert.equal(a.primitive.show, false);
    releaseB(); assert.equal(a.primitive.show, true); assert.equal(b.primitive.show, false);
    assert.equal(h.unrelated.show, true); assert.equal(h.unrelated.isDestroyed(), false);
    h.scene.setXray(false);
    assert.equal(a.primitive.appearance!.translucent, false);
    assert.equal((a.primitive.appearance!.renderState as { depthTest: { enabled: boolean } }).depthTest.enabled, true);
    h.scene.destroy(); assert.equal(h.primitives.length, 1); assert.equal(h.unrelated.isDestroyed(), false);
    assert.equal(a.primitive.isDestroyed(), true); assert.equal(b.primitive.isDestroyed(), true);
    assert.ok(h.renders > 0);
  } finally { h.scene.destroy(); h.primitives.destroy(); }
});

test('replacement preserves visibility and destroys the prior owned primitive only after admission', async () => {
  const h = harness(), first = await preparePipelineNode(plan(), 'same'), next = await preparePipelineNode(plan(), 'same');
  try {
    h.scene.put(first); h.scene.setVisible('same', false); h.scene.put(next);
    assert.equal(first.primitive.isDestroyed(), true); assert.equal(next.primitive.show, false);
    assert.equal(h.scene.vertices, next.vertices); assert.equal(h.primitives.length, 2);
    assert.equal(h.unrelated.isDestroyed(), false);
  } finally { h.scene.destroy(); h.primitives.destroy(); }
});

test('pipeline presentation shows depth-tested pipes, including late nodes, then restores workbench visibility and explicit x-ray', async () => {
  const h = harness(), a = await preparePipelineNode(plan('a'), 'a'), b = await preparePipelineNode(plan('b'), 'b');
  try {
    const depthTested = (n: PipelineSceneNode) => {
      const state = n.primitive.appearance!.renderState as {depthTest:{enabled:boolean};depthMask:boolean};
      return state.depthTest.enabled && state.depthMask && !n.primitive.appearance!.translucent;
    };
    h.scene.put(a); assert.equal(depthTested(a), true);
    h.scene.setXray(true); assert.equal(depthTested(a), false);
    h.scene.setVisible('a', false);
    h.scene.setPresentationVisible(true);
    assert.equal(a.primitive.show, true); assert.equal(depthTested(a), true);
    h.scene.put(b); assert.equal(depthTested(b), true);
    const release = h.scene.suspend(); assert.deepEqual(h.scene.getPresentationBounds(), []);
    release(); assert.deepEqual(h.scene.getPresentationBounds(), [a.bounds, b.bounds]);
    h.scene.setPresentationVisible(false); assert.equal(b.primitive.show, false);
    h.scene.setPresentationVisible(undefined);
    assert.equal(a.primitive.show, false); assert.equal(b.primitive.show, true);
    assert.equal(b.primitive.appearance!.translucent, true); assert.equal(h.unrelated.show, true);
  } finally { h.scene.destroy(); h.primitives.destroy(); }
});

test('aggregate admission counts retained geometry, credits replacements, and leaves existing nodes intact on overflow', () => {
  const h = harness(), base = plan();
  // A CPU-only primitive stands in for already prepared GPU geometry; its retained vertex cost is real metadata.
  const large = { ...base, path: Array.from({ length: 4000 }, () => base.path[0]) };
  const make = (key: string): PipelineSceneNode => ({ key, plan: large, primitive: new Primitive(), bounds: new BoundingSphere(), vertices: pipelineVertexEstimate(large.path.length) });
  const first = make('first'), excess = make('excess');
  try {
    h.scene.put(first); assert.ok(h.scene.vertices < PIPELINE_RENDER_VERTEX_LIMIT);
    assert.equal(h.scene.canFit(large, 'first'), true); assert.equal(h.scene.canFit(large, 'excess'), false);
    assert.throws(() => h.scene.put(excess), /累计显示顶点/);
    assert.equal(excess.primitive.isDestroyed(), true); assert.equal(first.primitive.isDestroyed(), false);
    assert.equal(h.scene.vertices, first.vertices); assert.equal(h.primitives.length, 2);
    h.scene.setVisible('first', false); assert.equal(h.scene.canFit(large, 'excess'), false, 'hidden primitives still retain their allocated budget');
  } finally { h.scene.destroy(); h.primitives.destroy(); }
});
