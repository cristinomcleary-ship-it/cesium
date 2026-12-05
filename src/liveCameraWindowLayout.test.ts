import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangeCameraWindows, constrainCameraWindow } from './liveCameraWindowLayout.ts';

const desktop = { width: 900, height: 580 };

test('single camera starts centered at a quarter of the host area', () => {
  for (const host of [desktop, { width: 318, height: 95 }]) {
    assert.deepEqual(arrangeCameraWindows([undefined], host), [{ x: .25, y: .25, width: .5, height: .5 }]);
  }
});

test('automatic camera windows leave visible gaps on landscape and portrait hosts', () => {
  for (const host of [desktop, { width: 300, height: 600 }]) {
    for (const count of [2, 3, 4]) {
      const windows = arrangeCameraWindows(Array(count).fill(undefined), host);
      for (let i = 0; i < count; ++i) {
        const a = windows[i];
        assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= 1 && a.y + a.height <= 1);
        for (const b of windows.slice(i + 1)) {
          assert.ok(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y);
        }
      }
    }
  }
});

test('manual placement survives changes to the number of sources and limits fit small viewports', () => {
  const saved = { x: .15, y: .04, width: .51, height: .4 };
  const [manual, automatic] = arrangeCameraWindows([saved, undefined], desktop);
  assert.deepEqual(manual, saved);
  assert.ok(automatic.y >= saved.y + saved.height);
  const clamped = constrainCameraWindow({ x: 2, y: -.5, width: .05, height: 2 }, { width: 160, height: 80 });
  assert.equal(clamped.x + clamped.width, 1);
  assert.equal(clamped.height, 1);
  assert.equal(clamped.y, 0);
});
