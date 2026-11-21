import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngineeringModelBindings, parseEngineeringCatalog } from '../engineeringComponents/catalog.ts';
import { automaticAnnotation, dimensionLabel, measureHologramGeometry } from './measurements.ts';
import { classifyHologramGeometry } from './classification.ts';
import { syntheticClassifiedHologramFixture } from './fixtures.ts';
const fingerprint = 'c'.repeat(64);
const ring = (radius: number, center: [number, number] = [0, 0], count = 32): [number, number][] => Array.from({ length: count }, (_, index) => [center[0] + radius * Math.cos(index * 2 * Math.PI / count), center[1] + radius * Math.sin(index * 2 * Math.PI / count)]);
const rectangle = (length: number, width: number, angle = 0): [number, number][] => [[-length / 2, -width / 2], [length / 2, -width / 2], [length / 2, width / 2], [-length / 2, width / 2]].map(([x, y]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)]);
const prism = (id: string, type: string, points: [number, number][], bottom = 0, top = 60) => ({ id, type, rings: [{ z: bottom, points }, { z: top, points }] });
const prepare = (specs: Parameters<typeof syntheticClassifiedHologramFixture>[0]) => {
  const source = syntheticClassifiedHologramFixture(specs), before = new Uint8Array(source.bytes).slice();
  const catalog = parseEngineeringCatalog(source.catalog, { assetFingerprint: fingerprint }), bindings = createEngineeringModelBindings(catalog, source.raw, { unitId: 'TEST' });
  const geometry = measureHologramGeometry(source.bytes, source.raw, bindings, fingerprint);
  classifyHologramGeometry(geometry, catalog, fingerprint); assert.deepEqual(new Uint8Array(source.bytes), before);
  return { geometry, catalog };
};
const close = (actual: number | undefined, expected: number, tolerance = 0.00001) => assert.ok(actual !== undefined && Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

test('circular pile actual 60m span, verified diameter, same-resource count and horizontal nearest center distance are distinct measurements', () => {
  const { geometry, catalog } = prepare([prism('p1', 'pile', ring(0.5)), prism('p2', 'pile', ring(0.5, [3, 4]), -20, 40), prism('column', 'column', ring(1))]);
  const pile = geometry.components.get('p1')!, dimension = (key: string) => pile.measurements.find(item => item.key === key);
  close(dimension('verticalSpan')?.value, 60); close(dimension('circularDiameter')?.value, 1); close(dimension('nearestCenterSpacing')?.value, 5);
  assert.equal(pile.classification?.find(item => item.key === 'resourceTypeCount')?.value, 2); assert.equal(pile.classification?.find(item => item.key === 'resourceTypeCount')?.unit, '件');
  assert.match(pile.classification!.find(item => item.key === 'nearestCenterSpacing')!.reason, /p2/);
  assert.deepEqual(pile.measurements.slice(0, 3).map(item => item.key), ['axisX', 'axisY', 'axisZ']);
  assert.equal(dimension('circularDiameter')?.method, 'source-validated-circle');
  const display = automaticAnnotation(dimension('verticalSpan')!); display.displayValue = 45; display.design = { value: 45, unit: 'm', source: 'synthetic dimension drawing', verified: true };
  assert.match(dimensionLabel(display), /45 m.*人工展示/); close(display.automatic?.value, 60, 1e-10);
  display.displayValue = null; assert.match(dimensionLabel(display), /60 m.*模型量测/); assert.equal(display.design.value, 45);
  classifyHologramGeometry(geometry, catalog, fingerprint); assert.equal(pile.measurements.filter(item => item.key === 'verticalSpan').length, 1, 'reclassification must be idempotent');
});

test('rotated cap measures actual rectangle edges, not XY AABB, and keeps negative source-Z coordinates with an unverified-datum warning', () => {
  const { geometry } = prepare([prism('cap', 'cap', rectangle(8, 4, Math.PI / 6), -4, -2)]), cap = geometry.components.get('cap')!;
  close(cap.measurements.find(item => item.key === 'orientedLength')?.value, 8); close(cap.measurements.find(item => item.key === 'orientedWidth')?.value, 4); close(cap.measurements.find(item => item.key === 'orientedHeight')?.value, 2);
  assert.ok(Math.abs(cap.measurements.find(item => item.key === 'axisX')!.value - 8) > 0.5);
  close(cap.classification?.find(item => item.key === 'sourceTopZ')?.value, -2, 1e-10); close(cap.classification?.find(item => item.key === 'sourceBottomZ')?.value, -4, 1e-10);
  assert.match(cap.classification!.find(item => item.key === 'sourceTopZ')!.reason, /基准未核验.*不是正式标高/);
  assert.ok(!cap.measurements.some(item => ['sourceTopZ', 'sourceBottomZ', 'resourceTypeCount'].includes(item.key)));
});

test('square, elliptical, tapered, tilted and under-sampled sections cannot masquerade as one verified circular diameter', () => {
  const ellipse = ring(1).map(([x, y]) => [x * 2, y] as [number, number]);
  const specs = [prism('square', 'pile', rectangle(2, 2)), prism('ellipse', 'column', ellipse), prism('eight', 'pile', ring(1, [0, 0], 8)),
    { id: 'tapered', type: 'column', rings: [{ z: 0, points: ring(1) }, { z: 5, points: ring(0.5) }, { z: 10, points: ring(1) }] },
    { id: 'tilted', type: 'pile', rings: [{ z: 0, points: ring(1) }, { z: 10, points: ring(1, [2, 0]) }] }];
  const { geometry } = prepare(specs);
  for (const component of geometry.components.values()) {
    assert.ok(!component.measurements.some(item => item.key === 'circularDiameter'), component.componentId);
    assert.match(component.classification!.find(item => item.key === 'circularDiameter')!.reason, /不能判定/);
    assert.ok(component.measurements.some(item => item.key === 'verticalSpan'));
  }
  assert.match(geometry.components.get('square')!.classification!.find(item => item.key === 'nearestCenterSpacing')!.reason, /至少一件/);
});

test('rectangular column gets cross-section dimensions; irregular caps and unsupported tunnel semantics fail explicitly without fabricated values', () => {
  const irregular: [number, number][] = [[-2, -1], [2, -1], [2, 1], [0, 2], [-2, 1]];
  const { geometry } = prepare([prism('column', 'column', rectangle(4, 2, Math.PI / 4), 1, 7), prism('irregular', 'cap', irregular, -1, 1), prism('roof', 'tunnel_roof', rectangle(10, 2), 10, 12)]);
  const column = geometry.components.get('column')!; close(column.measurements.find(item => item.key === 'orientedLength')?.value, 4); close(column.measurements.find(item => item.key === 'orientedWidth')?.value, 2);
  assert.ok(!geometry.components.get('irregular')!.measurements.some(item => item.key === 'orientedLength'));
  assert.match(geometry.components.get('irregular')!.classification!.find(item => item.key === 'orientedLength')!.reason, /不能判定/);
  assert.match(geometry.components.get('roof')!.classification!.find(item => item.key === 'semanticDimensions')!.reason, /没有经核验.*不猜测/);
  assert.equal(geometry.components.get('roof')!.measurements.length, 3);
});
