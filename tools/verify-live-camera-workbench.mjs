// Uses live streams with synthetic camera placements in a marked, disposable project.
// Evidence contains state and counts only. No screenshots, response bodies or stream URLs.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:5328').origin;
assert.equal(new URL(origin).hostname, '127.0.0.1');
assert.notEqual(new URL(origin).port, '5289');
assert.equal(await (await fetch(origin + '/__isolated-camera-test', { redirect: 'error' })).text(), 'isolated-live-camera-test',
  'A marked disposable data root must be running before testing camera placements.');
const output = resolve(process.env.LIVE_CAMERA_UI_OUT || 'output/live-camera-windows-20261205');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || join(homedir(),
  '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
const report = { passed: false, browser: '', checks: [], errors: [] };
let browser, phase = 'startup';
const check = (name, data) => { report.checks.push({ name, ...data }); console.log('PASS', name); };
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  report.browser = browser.version();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on('pageerror', () => report.errors.push({ phase, type: 'pageerror' }));
  await page.addInitScript(() => {
    const frames = new WeakMap(), requests = new Map(), active = new Map();
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      const result = draw.apply(this, args);
      if (args[0] instanceof ImageBitmap) frames.set(this.canvas, (frames.get(this.canvas) || 0) + 1);
      return result;
    };
    // Keep per-device counters and a browser-side cutoff switch. All frames
    // still travel through the real relay, multipart decoder and video canvas.
    const fetchResource = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const match = /^\/api\/live-cameras\/([\w-]+)\/stream$/.exec(url.pathname);
      if (url.origin !== location.origin || !match) return fetchResource(input, init);
      const id = match[1], disconnect = new AbortController();
      const signal = init?.signal ? AbortSignal.any([init.signal, disconnect.signal]) : disconnect.signal;
      requests.set(id, (requests.get(id) || 0) + 1);
      active.set(id, disconnect);
      const release = () => { if (active.get(id) === disconnect) active.delete(id); };
      signal.addEventListener('abort', release, { once: true });
      return fetchResource(input, { ...init, signal }).then(response => {
        if (!response.ok) release();
        return response;
      }, error => { release(); throw error; });
    };
    window.liveProbe = { requests, active, frameCount: id => {
      const canvas = document.querySelector(`[data-camera-window="${CSS.escape(id)}"] canvas`);
      return frames.get(canvas) || 0;
    } };
  });
  const mapTile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await page.route('**/__basemap/**', r => r.fulfill({ contentType: 'image/png', body: mapTile }));
  const display = page.locator('[data-sp-live]');
  const select = page.locator('[data-sp-camera]');
  const extra = page.locator('[data-sp-camera-extra]');
  const panel = page.locator('[data-panel=live-cameras] form');
  const chosen = panel.locator('select[name=camera]');
  const goto = async () => {
    await page.goto(origin + '/?screen=display', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__managementWorkspace?.ui?.getSnapshot()?.projectId === 'safety:project');
    await display.waitFor({ state: 'visible' });
  };
  const windows = page.locator('[data-sp-camera-windows]');
  const card = id => windows.locator(`[data-camera-window="${id}"]`);
  const nextFrames = async ids => {
    await page.waitForFunction(ids => ids.every(id =>
      document.querySelector(`[data-camera-window="${CSS.escape(id)}"]`)?.dataset.status === 'live'),
      ids, { timeout: 35000, polling: 100 });
    const samples = await page.evaluate(ids => ids.map(id => [id, window.liveProbe.frameCount(id)]), ids);
    await page.waitForFunction(previous => previous.every(([id, count]) =>
      document.querySelector(`[data-camera-window="${CSS.escape(id)}"]`)?.dataset.status === 'live' &&
      window.liveProbe.frameCount(id) >= count + 2), samples, { timeout: 35000, polling: 100 });
  };
  const requests = id => page.evaluate(id => window.liveProbe.requests.get(id) || 0, id);
  const bounds = async locator => {
    const value = await locator.boundingBox();
    assert.ok(value && value.width > 0 && value.height > 0, 'visible control bounds');
    return value;
  };
  const near = (a, b, label, tolerance = 2) => assert.ok(Math.abs(a - b) <= tolerance, label);
  const sameBounds = (a, b) => {
    for (const key of ['x', 'y', 'width', 'height']) near(a[key], b[key], 'unchanged window ' + key);
  };
  const drag = async (locator, dx, dy) => {
    const rect = await bounds(locator);
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 }); await page.mouse.up();
  };
  const state = (screen = 'display') => page.evaluate(async expectedScreen => {
    const viewer = window.__managementWorkspace.viewer;
    const { camera, scene } = viewer;
    // The two screens give the same Viewer different CSS sizes. Sample only
    // after Cesium has resized its drawing buffer and updated the aspect ratio.
    // Never force a resize or change the camera to produce the expected result.
    const deadline = performance.now() + 10000;
    let layout, previousSize, stableFrames = 0;
    while (stableFrames < 3) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const canvas = viewer.canvas, frustum = camera.frustum;
      layout = { screen: document.body.classList.contains('scene-presentation-open') ? 'display' : 'workbench',
        viewport: [innerWidth, innerHeight], css: [canvas.clientWidth, canvas.clientHeight],
        buffer: [scene.drawingBufferWidth, scene.drawingBufferHeight], aspect: frustum.aspectRatio,
        fov: frustum.fov, near: frustum.near, far: frustum.far };
      const [cw, ch] = layout.css, [bw, bh] = layout.buffer;
      const size = JSON.stringify([layout.screen, layout.viewport, layout.css, layout.buffer]);
      const correct = layout.screen === expectedScreen && cw > 0 && ch > 0 && bw > 0 && bh > 0 &&
        Math.abs(bw - cw / ch * bh) <= 2 && Math.abs(frustum.aspectRatio - bw / bh) < 1e-12;
      stableFrames = correct ? (size === previousSize ? stableFrames + 1 : 1) : 0;
      previousSize = size;
      if (performance.now() > deadline) throw Error('Cesium resize did not settle: ' + JSON.stringify(layout));
    }
    const coords = v => [v.x, v.y, v.z];
    return { layout, position: coords(camera.positionWC), direction: coords(camera.directionWC), up: coords(camera.upWC),
      frustum: Array.from({ length: 16 }, (_, i) => camera.frustum.projectionMatrix[i]), primitives: scene.primitives.length,
      heading: camera.heading * 180 / Math.PI, entityCount: viewer.entities.values.length };
  }, screen);
  const delta = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  const restored = async original => {
    const after = await state(original.layout.screen);
    assert.deepEqual(after.layout.viewport, original.layout.viewport);
    assert.deepEqual(after.layout.css, original.layout.css);
    assert.deepEqual(after.layout.buffer, original.layout.buffer);
    assert.ok(delta(original.position, after.position) < 1e-5, 'camera position restore');
    assert.ok(delta(original.direction, after.direction) < 1e-9 && delta(original.up, after.up) < 1e-9, 'camera direction restore');
    const errors = original.frustum.map((v, i) => Math.abs(v - after.frustum[i]));
    const largest = Math.max(...errors);
    if (!(largest < 1e-9)) {
      report.projectionMismatch = { index: errors.indexOf(largest), difference: largest, expected: original.layout, actual: after.layout };
      assert.fail('projection restore: ' + JSON.stringify(report.projectionMismatch));
    }
    assert.equal(after.primitives, original.primitives, 'live projection must release its primitive');
    assert.equal(after.entityCount, original.entityCount);
    assert.ok(await page.evaluate(() => window.__managementWorkspace.viewer.entities.getById('synthetic-live-check') === window.liveCheckEntity));
  };
  await goto();
  const preexisting = await page.evaluate(async () => Object.keys((await (await fetch('/api/live-camera-poses')).json()).poses).length);
  if (preexisting) {
    // Allow a retry against the same disposable database. Keep the real saved records.
    await page.route('**/api/live-camera-poses', r => r.fulfill({ json: { poses: {}, revisions: {} } }), { times: 1 });
  }
  phase = 'unconfigured camera to editor';
  await display.click();
  await page.waitForFunction(() => document.querySelector('[data-sp-camera]')?.options.length >= 2);
  const ids = await select.locator('option').evaluateAll(options => options.slice(0, 2).map(o => o.value));
  await select.selectOption(ids[1]);
  await page.waitForFunction(() => document.querySelector('[data-sp-camera-status]').textContent.includes('尚未设置'));
  await nextFrames([ids[1]]);
  await page.locator('[data-sp-camera-setup]').click();
  await panel.waitFor({ state: 'visible' });
  assert.equal(await chosen.inputValue(), ids[1]);
  check(phase, { uncalibratedWindowPlayed: true, preselectedSecondCamera: true, freshStore: preexisting === 0 });

  phase = 'capture, edit and persist two distinct poses';
  const headings = [37, 88];
  for (const index of [1, 0]) {
    await chosen.selectOption(ids[index]);
    await page.evaluate(i => {
      const { camera } = window.__managementWorkspace.viewer;
      camera.cancelFlight();
      camera.setView({ destination: camera.position.constructor.fromDegrees(111 + i / 10, 34, 80 + i),
        orientation: { heading: .6 + i / 4, pitch: -.1, roll: 0 } });
    }, index);
    await panel.locator('[data-capture]').click();
    assert.ok(Math.abs(Number(await panel.locator('[name=longitude]').inputValue()) - 111 - index / 10) < 1e-8);
    await panel.locator('[name=heading]').fill(String(headings[index]));
    await panel.locator('[name=distance]').fill(String(14 + index));
    const saved = page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/live-camera-poses/' + ids[index]);
    await panel.locator('button[type=submit]').click();
    assert.equal((await saved).status(), 200);
    await page.waitForFunction(() => document.querySelector('.live-camera-status').textContent.includes('机位已保存'));
  }
  await goto();
  const reloaded = await page.evaluate(async () => (await (await fetch('/api/live-camera-poses')).json()).poses);
  for (const [index, id] of ids.entries()) {
    assert.equal(reloaded[id].heading, headings[index]);
    assert.equal(reloaded[id].distance, 14 + index);
  }
  check(phase, { cameras: ids.length, reloaded: true });
  await page.evaluate(() => {
    const viewer = window.__managementWorkspace.viewer;
    window.liveCheckEntity = viewer.entities.add({ id: 'synthetic-live-check' });
    viewer.camera.cancelFlight();
  });
  phase = 'measure display and workbench without live monitoring';
  const initial = await state();
  await page.locator('[data-sp-action=workbench]').click();
  const workbench = await state('workbench');
  report.layoutBaselines = { display: initial.layout, workbench: workbench.layout };
  await page.locator('#returnScenePresentation').click();
  await restored(initial);
  const [first, second] = ids;
  phase = 'centered quarter window and single-camera switching';
  await display.click();
  await nextFrames([first]);
  const host = await bounds(windows), single = await bounds(card(first));
  near(single.width, host.width / 2, 'default half width');
  near(single.height, host.height / 2, 'default half height');
  near(single.x, host.x + host.width / 4, 'horizontally centered');
  near(single.y, host.y + host.height / 4, 'vertically centered');
  assert.equal(await card(first).getAttribute('data-spatial'), 'false');
  for (const [index, id] of ids.entries()) {
    await select.selectOption(id);
    await nextFrames([id]);
    const live = await state();
    assert.equal(await windows.locator('[data-camera-window]').count(), 1);
    assert.equal(live.primitives, initial.primitives);
    assert.ok(Math.abs(live.heading - headings[index]) < .001);
    assert.equal(live.entityCount, initial.entityCount);
  }
  const sameStream = await requests(second);
  await card(second).locator('[data-camera-spatial]').click();
  await page.waitForFunction(count => window.__managementWorkspace.viewer.scene.primitives.length === count + 1, initial.primitives);
  assert.equal(await card(second).getAttribute('data-spatial'), 'true');
  await card(second).locator('[data-camera-spatial]').click();
  await nextFrames([second]);
  assert.equal((await state()).primitives, initial.primitives);
  assert.equal(await requests(second), sameStream, 'spatial and window mode must share the same stream');
  await display.click();
  await restored(initial);
  check(phase, { centered: true, defaultAreaFraction: single.width * single.height / (host.width * host.height),
    liveStreams: 2, spatialProjectionVerified: true, cameraAndEntityRestored: true });

  phase = 'two live canvases, move, resize and spatial mode';
  await display.click();
  await nextFrames([first]);
  const retained = await requests(first), beforeAdd = await state();
  await extra.selectOption(second);
  await nextFrames(ids);
  const added = await requests(second);
  assert.ok(delta(beforeAdd.direction, (await state()).direction) < 1e-9, 'adding a feed must keep the current camera');
  assert.equal(await windows.locator('[data-camera-window]').count(), 2);
  const addChoices = await extra.locator('option').evaluateAll(options => options.map(o => o.value));
  for (const id of ids) assert.ok(!addChoices.includes(id), 'already open camera must be absent from add choices');
  const a = await bounds(card(first)), b = await bounds(card(second));
  const overlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  assert.ok(overlap < a.width * a.height * .01, 'new automatic tiles must be simultaneously visible');
  await select.selectOption(second);
  await select.selectOption(first);
  assert.equal(await windows.locator('[data-camera-window]').count(), 2);
  assert.equal(await requests(first), retained);
  assert.equal(await requests(second), added);
  const dragDx = a.x - host.x > 30 ? -22 : 22;
  const dragDy = a.y - host.y > 30 ? -22 : 22;
  await drag(card(first).locator('[data-camera-move]'), dragDx, dragDy);
  const moved = await bounds(card(first));
  near(moved.x - a.x, dragDx, 'drag changed x'); near(moved.y - a.y, dragDy, 'drag changed y');
  near(moved.width, a.width, 'drag kept width');
  sameBounds(b, await bounds(card(second)));
  await drag(card(first).locator('[data-camera-resize]'), -24, -20);
  const resized = await bounds(card(first));
  assert.ok(resized.width < moved.width - 8 && resized.height < moved.height - 8, 'resize changed the selected dimensions');
  near(resized.x, moved.x, 'resize kept x'); near(resized.y, moved.y, 'resize kept y');
  sameBounds(b, await bounds(card(second)));
  await card(first).locator('[data-camera-spatial]').click();
  await page.waitForFunction(count => window.__managementWorkspace.viewer.scene.primitives.length === count + 1, initial.primitives);
  await nextFrames([second]);
  await card(first).locator('[data-camera-spatial]').click();
  await nextFrames(ids);
  sameBounds(resized, await bounds(card(first)));
  assert.equal(await requests(first), retained);
  assert.equal(await requests(second), added);
  check(phase, { liveCanvases: 2, bothAdvanced: true, movedAndResizedIndependently: true, spatialReusedStream: true });

  phase = 'disconnect, reconnect and close one camera while the other plays';
  await page.evaluate(id => window.liveProbe.active.get(id).abort(), second);
  await card(second).locator('[data-camera-retry]').waitFor({ state: 'visible' });
  assert.equal(await card(second).getAttribute('data-status'), 'error');
  await nextFrames([first]);
  sameBounds(resized, await bounds(card(first)));
  await card(second).locator('[data-camera-retry]').click();
  await nextFrames(ids);
  assert.equal(await requests(second), added + 1);
  await card(second).locator('[data-camera-close]').click();
  await card(second).waitFor({ state: 'detached' });
  await nextFrames([first]);
  assert.equal(await requests(first), retained, 'the surviving stream must stay connected');
  assert.equal(await page.evaluate(id => window.liveProbe.active.has(id), second), false);
  sameBounds(resized, await bounds(card(first)));
  await display.click();
  await restored(initial);
  assert.equal(await page.evaluate(() => window.liveProbe.active.size), 0);
  check(phase, { simulatedIndependentFailure: true, liveReconnect: true, survivorUninterrupted: true, activeAfterExit: 0 });

  phase = 'interrupted stream then reconnect';
  await page.route('**/api/live-cameras/*/stream', route => route.fulfill({ status: 503, json: { error: 'isolated offline check' } }), { times: 1 });
  await display.click();
  await page.locator('[data-sp-camera-retry]').waitFor({ state: 'visible' });
  await restored(initial);
  await page.locator('[data-sp-camera-retry]').click();
  await nextFrames([first]);
  check(phase, { simulatedConnectionFailure: true, reconnectedToRealStream: true });
  phase = 'switch to an existing theme then return to workbench';
  await page.locator('[data-sp-view=overview]').click();
  await page.locator('[data-sp-live-panel]').waitFor({ state: 'hidden' });
  assert.equal(await display.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.liveProbe.active.size), 0);
  assert.equal(await windows.locator('[data-camera-window]').count(), 0);
  assert.equal(await page.locator('[data-sp-view=overview]').getAttribute('aria-pressed'), 'true');
  const beneathLive = await state();
  await display.click();
  await nextFrames([first]);
  await display.click();
  await restored(beneathLive);
  assert.equal(await page.locator('[data-sp-view=overview]').getAttribute('aria-pressed'), 'true');
  await page.locator('[data-sp-action=workbench]').click();
  await page.locator('.scene-presentation').waitFor({ state: 'hidden' });
  await restored(workbench);
  check(phase, { overviewActive: true, priorThemeRestored: true, priorWorkbenchSceneRestored: true });
  phase = 'two cameras and keyboard adjustment on a narrow map';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#returnScenePresentation').click();
  await display.click();
  await nextFrames([first]);
  await extra.selectOption(second);
  await nextFrames(ids);
  const narrowHost = await bounds(windows);
  const videoHeights = [];
  for (const id of ids) {
    const box = await bounds(card(id));
    assert.ok(box.x >= narrowHost.x - 1 && box.x + box.width <= narrowHost.x + narrowHost.width + 1);
    const video = await bounds(card(id).locator('canvas'));
    const header = await bounds(card(id).locator('header'));
    assert.ok(video.height > header.height, 'narrow window must leave more space for video than its title bar: ' + video.height);
    videoHeights.push(video.height);
  }
  const narrowBox = await bounds(card(first));
  await card(first).locator('[data-camera-resize]').focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok((await bounds(card(first))).width < narrowBox.width - 3);
  await display.click();
  assert.equal(await page.evaluate(() => window.liveProbe.active.size), 0);
  check(phase, { viewportWidth: 390, bothAdvanced: true, keyboardResize: true, videoHeights });
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  // User data and camera addresses must never be printed if a device is offline.
  report.errors.push({ phase, type: error?.name ?? 'Error', message: String(error?.message).replace(/(?:https?|rtsp):\/\/\S+/gi, '[address]').slice(0, 500) });
  console.error('FAIL', phase, report.errors.at(-1).message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'live-camera-workbench.json'), JSON.stringify(report, null, 2));
}
