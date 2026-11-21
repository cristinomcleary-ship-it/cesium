import test from 'node:test';
import assert from 'node:assert/strict';
import { Cartesian3, Matrix4 } from 'cesium';
import { createEngineeringModelBindings, parseEngineeringCatalog } from '../engineeringComponents/catalog.ts';
import { automaticAnnotation, convertDimension, dimensionLabel, measureHologramGeometry } from './measurements.ts';
import { syntheticHologramFixture } from './fixtures.ts';
import { hologramOffsets } from './scene.ts';
import { defaultHologramDisplay } from './types.ts';
const fingerprint = 'a'.repeat(64), modelHash = 'b'.repeat(64);
const near = (actual: number[], expected: number[]) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 1e-10), JSON.stringify({ actual, expected }));
const prepare = () => {
  const source = syntheticHologramFixture(), catalog = parseEngineeringCatalog(source.catalog, { assetFingerprint: fingerprint });
  const bindings = createEngineeringModelBindings(catalog, source.raw, { unitId: 'TEST' });
  return { source, bindings, geometry: measureHologramGeometry(source.bytes, source.raw, bindings, modelHash) };
};
test('measures referenced vertices in source Z-up metres, respecting stride and root conversion exactly once', () => {
  const { source, geometry } = prepare(), before = new Uint8Array(source.bytes).slice();
  assert.equal(geometry.vertexCount, 16);
  near(geometry.components.get('pile')!.minimum, [9, 18, 27]);
  near(geometry.components.get('pile')!.maximum, [11, 22, 33]);
  near(geometry.components.get('column')!.center, [10, 20, 42]);
  near(geometry.components.get('pile')!.measurements.map(item => item.value), [2, 4, 6]);
  assert.ok(geometry.components.get('pile')!.measurements.every(item => item.method === 'source-axis-aabb' && item.geometryVersion === modelHash));
  assert.deepEqual(new Uint8Array(source.bytes), before, 'source GLB must be immutable');
});
test('explosion is deterministic, staged, and affects only chosen copy-node transforms', () => {
  const { geometry } = prepare(), baseline = Matrix4.toArray(geometry.components.get('column')!.originalMatrix);
  const config = { ...defaultHologramDisplay(), mode: 'exploded' as const, distance: 5, direction: [0, 0, 2] as [number, number, number], step: 1 };
  const offsets = hologramOffsets(geometry, config); assert.deepEqual(offsets.get('column'), [0, 0, 5]);
  const parentTranslation = Matrix4.multiplyByPointAsVector(geometry.components.get('column')!.sourceToParent, Cartesian3.fromArray(offsets.get('column')!), new Cartesian3());
  assert.ok(Cartesian3.equalsEpsilon(parentTranslation, new Cartesian3(0, 0, 5), 1e-10, 1e-10));
  assert.deepEqual(hologramOffsets(geometry, { ...config, step: 0 }).get('column'), [0, 0, 0]);
  assert.deepEqual(hologramOffsets(geometry, { ...config, level: 'component', componentId: 'pile' }).get('pile'), [0, 0, 5]);
  assert.deepEqual(hologramOffsets(geometry, { ...config, level: 'component', componentId: 'pile' }).get('column'), [0, 0, 0]);
  assert.deepEqual(Matrix4.toArray(geometry.components.get('column')!.originalMatrix), baseline);
  assert.throws(() => hologramOffsets(geometry, { ...config, distance: Infinity }), /范围/);
});
test('dimension display units/manual overrides do not replace geometric measurements or verified design', () => {
  const { geometry } = prepare(), dimension = geometry.components.get('pile')!.measurements[2];
  const value = automaticAnnotation(dimension); value.unit = 'mm';
  assert.equal(convertDimension(6, 'm', 'mm'), 6000); assert.match(dimensionLabel(value), /6000 mm.*模型量测/);
  value.displayValue = 5500; assert.match(dimensionLabel(value), /5500 mm.*人工展示/);
  assert.equal(value.automatic!.value, 6); assert.equal(value.design, undefined);
  value.displayValue = null; assert.match(dimensionLabel(value), /6000 mm.*模型量测/);
});
test('unsupported or malformed geometry fails closed instead of producing invented dimensions', () => {
  const { source, bindings } = prepare();
  const wrongRoot = structuredClone(source.raw); wrongRoot.nodes[0].rotation = [0, 0, 0, 1];
  assert.throws(() => measureHologramGeometry(source.bytes, wrongRoot, bindings, modelHash), /坐标轴/);
  const external = { ...source.raw, buffers: [{ ...source.raw.buffers[0], uri: 'https://outside.invalid/mesh.bin' }] };
  assert.throws(() => measureHologramGeometry(source.bytes, external, bindings, modelHash), /外部请求/);
  assert.throws(() => measureHologramGeometry(source.bytes, { ...source.raw, animations: [{}] }, bindings, modelHash), /静态/);
  const wrongAccessor = structuredClone(source.raw); wrongAccessor.accessors[0].count = 6_000_001;
  assert.throws(() => measureHologramGeometry(source.bytes, wrongAccessor, bindings, modelHash), /访问器/);
  const outOfBounds = source.bytes.slice(0), view = new DataView(outOfBounds), jsonLength = view.getUint32(12, true);
  view.setUint16(28 + jsonLength + 9 * 16, 999, true);
  assert.throws(() => measureHologramGeometry(outOfBounds, source.raw, bindings, modelHash), /三角索引/);
});
