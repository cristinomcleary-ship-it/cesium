import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

// An isolated loopback Vite fixture needs no live camera, accounts, or project database.
const service = await createServer({
  configFile: false, cacheDir: 'output/live-camera-projection-fixture/vite-cache',
  define: { CESIUM_BASE_URL: JSON.stringify('/node_modules/cesium/Build/Cesium') },
  optimizeDeps: { include: ['cesium'], noDiscovery: true },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
});
let browser;
try {
  await service.listen();
  const origin = `http://127.0.0.1:${service.httpServer.address().port}`;
  const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || join(homedir(),
    '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin + '/tools/fixtures/live-camera.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.liveTest);
  const state = () => page.evaluate(() => window.liveTest.state());
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 15000 });
  const initial = await state();
  await page.evaluate(() => window.liveTest.open('alpha'));
  await page.evaluate(() => window.liveTest.push(false));
  await wait(() => window.liveTest.pixels()[0][0] > 190);
  const rgba = await page.evaluate(() => window.liveTest.pixels());
  const colors = rgba.map(pixel => pixel.map(x => Number(x > 170)));
  assert.deepEqual(colors, [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]]);
  const outsideQuarter = await page.evaluate(() => window.liveTest.pixels([[.24,.5],[.76,.5],[.5,.24],[.5,.76]]));
  assert.ok(outsideQuarter.every(rgb => Math.max(...rgb) < 32), 'Default image must fit the centre half-width and half-height');
  await page.evaluate(() => window.liveTest.layout(.04, .04, .24, .24));
  const moved = await page.evaluate(() => window.liveTest.pixels([[.08,.08],[.23,.08],[.35,.5],[.285,.15]]));
  assert.ok(moved[0][0] > 190 && moved[1][1] > 190 && moved.slice(2).every(rgb => Math.max(...rgb) < 32),
    'The spatial plane must follow the resized rectangle without a new frame');
  await page.evaluate(() => window.liveTest.layout(.25, .25, .5, .5));
  const live = await state();
  assert.equal(live.primitives, initial.primitives + 1);
  assert.ok(live.cameraPositionError < .001);
  for (const [key, expected] of Object.entries({ heading: 42, pitch: -12, roll: 11, fov: 65 })) {
    assert.ok(Math.abs(live.pose[key] - expected) < .001, key);
  }
  await page.evaluate(() => window.liveTest.push(true));
  await wait(() => window.liveTest.pixels()[0][2] > 190 && window.liveTest.pixels()[0][0] < 30);
  await page.evaluate(() => window.liveTest.pan());
  await wait(() => window.liveTest.pixels().every(pixel => Math.max(...pixel) < 32));
  await page.evaluate(() => window.liveTest.open('bravo'));
  assert.equal((await state()).primitives, initial.primitives);
  await page.evaluate(() => window.liveTest.push(false));
  await wait(() => window.liveTest.pixels()[0][0] > 190);
  await page.evaluate(() => window.liveTest.end());
  await wait(() => window.liveTest.state().statuses.at(-1) === 'error');
  const ended = await state();
  assert.equal(ended.primitives, initial.primitives);
  assert.equal(ended.connections, 2);
  assert.equal(ended.disconnects, 2);
  await page.evaluate(() => { window.liveTest.open('pending'); window.liveTest.close(); window.liveTest.open('denied'); });
  await wait(() => window.liveTest.state().statuses.at(-1) === 'error');
  const last = await state();
  assert.equal(last.primitives, initial.primitives);
  assert.equal(last.connections, last.disconnects);
  assert.deepEqual(last.statuses, ['connecting', 'live', 'connecting', 'live', 'error', 'connecting', 'connecting', 'error']);
  const recovered = [];
  for (const mode of ['2D', 'CV', 'ortho', '3D']) {
    const before = await page.evaluate(mode => {
      window.liveNavigationTest.setMode(mode);
      window.liveNavigationTest.viewpoint();
      return window.liveNavigationTest.snapshot();
    }, mode);
    await page.evaluate(() => window.liveNavigationTest.start());
    await page.evaluate(() => window.liveTest.push(false));
    await wait(() => window.liveTest.pixels()[0][0] > 190);
    const active = await state();
    assert.ok(active.cameraPositionError < .001);
    const after = await page.evaluate(() => {
      window.liveNavigationTest.stop();
      return window.liveNavigationTest.snapshot();
    });
    assert.equal(after.mode, before.mode);
    for (const key of ['position', 'up', 'direction', 'transform', 'frustum']) {
      assert.ok(after[key].every((x, i) => Math.abs(x - before[key][i]) < 1e-6), mode + ' ' + key);
    }
    assert.equal(after.begins, after.ends);
    recovered.push(mode);
  }
  const userSelected = await page.evaluate(() => {
    window.liveNavigationTest.setMode('2D');
    window.liveNavigationTest.start();
    window.liveNavigationTest.setMode('CV');
    window.liveNavigationTest.stop();
    return window.liveNavigationTest.snapshot();
  });
  assert.equal(userSelected.mode, 1);
  assert.equal(userSelected.begins, userSelected.ends);
  for (const operation of ['retain', 'removeTarget', 'removeSource']) {
    const before = await page.evaluate(() => window.trackingTest.startTracking());
    assert.equal((await page.evaluate(() => window.trackingTest.inspect())).identityFrame, false);
    await page.evaluate(() => window.liveNavigationTest.start());
    await page.evaluate(() => window.liveTest.push(false));
    await wait(() => window.liveTest.pixels()[0][0] > 190);
    const detached = await page.evaluate(() => window.trackingTest.inspect());
    assert.equal(detached.tracked, null);
    assert.equal(detached.identityFrame, true);
    if (operation !== 'retain') await page.evaluate(key => window.trackingTest[key](), operation);
    await page.evaluate(() => window.liveNavigationTest.stop());
    const after = await page.evaluate(() => window.trackingTest.inspect());
    assert.equal(after.tracked, operation === 'retain' ? 'tracked-A' : null);
    assert.equal(after.identityFrame, operation !== 'retain');
    if (operation === 'retain') {
      for (const key of ['position', 'direction', 'up']) {
        assert.ok(after[key].every((x, i) => Math.abs(x - before[key][i]) < 1e-6), 'tracking ' + key);
      }
    }
  }
  // Two streams can show independent content. Switching presentation uses the
  // latest frame immediately, without starting another connection or JPEG decode.
  const baseline = await page.evaluate(() => window.monitorTest.stats().decoded);
  const existingPrimitives = (await state()).primitives;
  await page.evaluate(() => window.monitorTest.start());
  await page.evaluate(() => Promise.all([window.liveTest.push(false, 'window-a'), window.liveTest.push(true, 'window-b')]));
  await wait(() => {
    const [a,b] = window.monitorTest.stats().colors;
    return a?.[0] > 190 && b?.[2] > 190;
  });
  assert.equal((await state()).primitives, existingPrimitives);
  await page.evaluate(() => window.monitorTest.toggle());
  await wait(() => window.liveTest.pixels()[0][0] > 190);
  const together = await page.evaluate(() => window.monitorTest.stats());
  assert.equal((await state()).primitives, existingPrimitives + 1);
  assert.deepEqual(together.sources, ['window-a', 'window-b']);
  assert.equal(together.decoded - baseline, 2);
  await page.evaluate(() => { window.monitorTest.hide(); window.monitorTest.stop(0); });
  assert.equal((await state()).primitives, existingPrimitives);
  await page.evaluate(() => window.liveTest.push(false, 'window-b'));
  await wait(() => window.monitorTest.stats().colors[1][0] > 190);
  const remaining = await page.evaluate(() => window.monitorTest.stats());
  assert.equal(remaining.colors[0], null);
  assert.deepEqual(remaining.sources, ['window-b']);
  await page.evaluate(() => window.monitorTest.stop(1));
  assert.equal((await state()).connections, (await state()).disconnects);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ pass: true, browser: browser.version(), colors, cameraPositionError: live.cameraPositionError,
    worldSpacePan: true, streamReplaced: true, remoteEndRemovedSurface: true, disconnected: last.disconnects,
    activePrimitives: last.primitives, recovered, manualMorphRespected: true, restoredTracking: true,
    removedTargetRemainsDetached: true, removedSourceRemainsDetached: true, centeredQuarter: true, spatialResizeAndMove: true,
    twoIndependentFrames: true, singleDecodePerFrame: true }));
} finally {
  await browser?.close();
  await service.close();
}
