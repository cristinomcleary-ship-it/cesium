import assert from 'node:assert/strict';
import test from 'node:test';
import { BoundingSphere, Cartesian3 } from 'cesium';
import { presentationOverrides, combinedSceneBounds } from './scenePresentationViews.ts';

test('every preset uses the same effective categories for the scene and its display summary', () => {
  const personal = Object.freeze({ photo: false, model: false, machine: false, pipe: false, cad: false });
  const items = Object.entries({ photo: '实景模型', model: '工程模型', machine: '施工机械', pipe: '地下管线', cad: 'CAD 图纸' })
    .map(([id, category]) => ({ id, category }));
  assert.deepEqual(presentationOverrides('pipelines', personal, items), { photo: false, model: true, machine: false, pipe: true, cad: false });
  assert.deepEqual(presentationOverrides('machinery', personal, items), { photo: true, model: false, machine: true, pipe: false, cad: false });
  assert.deepEqual(presentationOverrides('overview', personal, items), { photo: true, model: true, machine: false, pipe: false, cad: false });
  assert.equal(presentationOverrides(undefined, personal, items), personal);
});

test('camera bounds include distant target extents and skip unavailable or invalid bounds', () => {
  const a = new BoundingSphere(new Cartesian3(20, 10, 30), 6), b = new BoundingSphere(new Cartesian3(20, 110, 30), 2);
  const invalid = new BoundingSphere(new Cartesian3(0, NaN, 0), 5);
  const result = combinedSceneBounds([a, undefined, invalid, b])!;
  for (const sphere of [a, b]) assert.ok(Cartesian3.distance(result.center, sphere.center) + sphere.radius <= result.radius + 1e-6);
  assert.equal(combinedSceneBounds([undefined, invalid, new BoundingSphere(Cartesian3.ZERO, -1)]), undefined);
});
