import test from 'node:test';
import assert from 'node:assert/strict';
import type { PlanningCadFeature } from '../temporaryWorksCad.ts';
import { selectablePipelineFeatures, cadBounds, fitCadView, cadToScreen, screenToCad, zoomCadView, hitCadFeature } from './cadSelection.ts';

const line = (id: string, points = [{ x: 0, y: 0 }, { x: 100, y: 0 }], extra: Partial<PlanningCadFeature> = {}): PlanningCadFeature =>
  ({ id, layer: '给水', sourceType: 'LINE', closed: false, points, ...extra });

test('pipe selection retains authored line identity and geometry; generated chains, faces, splines and invalid lines are excluded', () => {
  const a = line('a'), b = line('b', [{ x: 100, y: 0 }, { x: 200, y: 0 }]);
  const original = [a, b, line('chain', undefined, { sourceType: 'LINE 组合' }), line('face', undefined, { sourceType: '3DFACE' }),
    line('spline', undefined, { sourceType: 'SPLINE' }), line('solid', undefined, { sourceType: 'SOLID' }), line('trace', undefined, { sourceType: 'TRACE' }),
    line('bad', [{ x: NaN, y: 0 }, { x: 1, y: 0 }]), line('zero', [{ x: 2, y: 2 }, { x: 2, y: 2 }])];
  const before = structuredClone(original);
  const eligible = selectablePipelineFeatures(original);
  assert.deepEqual(eligible, [a, b]); assert.equal(eligible[0], a); assert.equal(eligible[1], b);
  assert.deepEqual(original, before, 'filter must neither join touching lines nor modify source arrays');
});

test('closed polyline and circular line remain selectable, including their implicit closing segment', () => {
  const ring = line('ring', [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], { closed: true, sourceType: 'CIRCLE' });
  const view = fitCadView(cadBounds([ring]), 400, 300);
  assert.deepEqual(selectablePipelineFeatures([ring]), [ring]);
  assert.equal(hitCadFeature([ring], cadToScreen({ x: 50, y: 50 }, view), view), ring);
  assert.equal(hitCadFeature([ring], cadToScreen({ x: 20, y: 70 }, view), view), undefined);
});

test('selection is by nearest line segment, never by bounding box or the first drawing feature', () => {
  const a = line('a'), b = line('b', [{ x: 0, y: 20 }, { x: 100, y: 20 }]);
  const view = fitCadView(cadBounds([a, b]), 400, 240);
  assert.equal(hitCadFeature([a, b], cadToScreen({ x: 60, y: 20 }, view), view), b);
  assert.equal(hitCadFeature([a, b], { x: 10, y: 10 }, view), undefined);
  const near = cadToScreen({ x: 60, y: 0 }, view);
  assert.equal(hitCadFeature([a], { x: near.x, y: near.y + 7 }, view), a);
  assert.equal(hitCadFeature([a], { x: near.x, y: near.y + 9 }, view), undefined);
});

test('zoom preserves the CAD coordinate under its cursor and screen-pixel pick tolerance', () => {
  const a = line('a'), initial = fitCadView(cadBounds([a]), 400, 240), anchor = { x: 120, y: 50 };
  const point = screenToCad(anchor, initial), zoomed = zoomCadView(initial, anchor, 5);
  assert.ok(Math.abs(screenToCad(anchor, zoomed).x - point.x) < 1e-10);
  assert.ok(Math.abs(screenToCad(anchor, zoomed).y - point.y) < 1e-10);
  const onLine = cadToScreen({ x: 40, y: 0 }, zoomed);
  assert.equal(hitCadFeature([a], { x: onLine.x, y: onLine.y + 7 }, zoomed), a);
  assert.equal(hitCadFeature([a], { x: onLine.x, y: onLine.y + 9 }, zoomed), undefined);
});

test('fit is finite for empty drawings, single-axis lines, tiny drawings and large engineering coordinates', () => {
  for (const features of [[], [line('horizontal')], [line('vertical', [{ x: 0, y: 0 }, { x: 0, y: 100 }])],
    [line('small', [{ x: 1, y: 1 }, { x: 1.000001, y: 1 }])],
    [line('engineering', [{ x: 38500000, y: 3200000 }, { x: 38500100, y: 3200050 }])]]) {
    const view = fitCadView(cadBounds(features), 320, 220);
    assert.ok([view.x, view.y, view.scale].every(Number.isFinite)); assert.ok(view.scale > 0);
    for (const feature of features) for (const point of feature.points) {
      const rendered = cadToScreen(point, view), restored = screenToCad(rendered, view);
      assert.ok(rendered.x >= 0 && rendered.x <= view.width); assert.ok(rendered.y >= 0 && rendered.y <= view.height);
      assert.ok(Math.abs(point.x - restored.x) < 1e-8 && Math.abs(point.y - restored.y) < 1e-8);
    }
  }
});
