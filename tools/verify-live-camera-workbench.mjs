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
const output = resolve(process.env.LIVE_CAMERA_UI_OUT || 'output/live-cameras-20261205');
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
    const decode = window.createImageBitmap.bind(window);
    window.liveDecodedFrames = 0;
    window.createImageBitmap = async (...args) => {
      const image = await decode(...args);
      if (args[0] instanceof Blob && args[0].type === 'image/jpeg') window.liveDecodedFrames++;
      return image;
    };
  });
  const mapTile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await page.route('**/__basemap/**', r => r.fulfill({ contentType: 'image/png', body: mapTile }));
  const display = page.locator('[data-sp-live]');
  const select = page.locator('[data-sp-camera]');
  const panel = page.locator('[data-panel=live-cameras] form');
  const chosen = panel.locator('select[name=camera]');
  const goto = async () => {
    await page.goto(origin + '/?screen=display', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__managementWorkspace?.ui?.getSnapshot()?.projectId === 'safety:project');
    await display.waitFor({ state: 'visible' });
  };
  const waitLive = async before => {
    await page.waitForFunction(count => document.querySelector('[data-sp-camera-status]')?.textContent === '直播中' &&
      window.liveDecodedFrames >= count + 2, before, { timeout: 35000, polling: 100 });
  };
  const state = () => page.evaluate(() => {
    const viewer = window.__managementWorkspace.viewer;
    const { camera, scene } = viewer;
    const coords = v => [v.x, v.y, v.z];
    return { position: coords(camera.positionWC), direction: coords(camera.directionWC), up: coords(camera.upWC),
      frustum: Array.from({ length: 16 }, (_, i) => camera.frustum.projectionMatrix[i]), primitives: scene.primitives.length,
      heading: camera.heading * 180 / Math.PI, entityCount: viewer.entities.values.length, frames: window.liveDecodedFrames };
  });
  const delta = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  const restored = async original => {
    const after = await state();
    assert.ok(delta(original.position, after.position) < 1e-5, 'camera position restore');
    assert.ok(delta(original.direction, after.direction) < 1e-9 && delta(original.up, after.up) < 1e-9, 'camera direction restore');
    assert.ok(delta(original.frustum, after.frustum) < 1e-9, 'projection restore');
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
  await page.locator('[data-sp-camera-setup]').click();
  await panel.waitFor({ state: 'visible' });
  assert.equal(await chosen.inputValue(), ids[1]);
  check(phase, { preselectedSecondCamera: true, freshStore: preexisting === 0 });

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
  const initial = await state();
  phase = 'switch live streams and restore scene';
  await display.click();
  for (const [index, id] of ids.entries()) {
    const before = await state();
    await select.selectOption(id);
    await waitLive(before.frames);
    const live = await state();
    assert.equal(live.primitives, initial.primitives + 1);
    assert.ok(Math.abs(live.heading - headings[index]) < .001);
    assert.equal(live.entityCount, initial.entityCount);
  }
  await display.click();
  await restored(initial);
  check(phase, { liveStreams: 2, minDecodedFramesPerSelection: 2, cameraAndEntityRestored: true });

  phase = 'interrupted stream then reconnect';
  await page.route('**/api/live-cameras/*/stream', route => route.fulfill({ status: 503, json: { error: 'isolated offline check' } }), { times: 1 });
  await display.click();
  await page.locator('[data-sp-camera-retry]').waitFor({ state: 'visible' });
  await restored(initial);
  const frames = (await state()).frames;
  await page.locator('[data-sp-camera-retry]').click();
  await waitLive(frames);
  check(phase, { simulatedConnectionFailure: true, reconnectedToRealStream: true });
  phase = 'switch to an existing theme then return to workbench';
  await page.locator('[data-sp-view=overview]').click();
  await page.locator('[data-sp-live-panel]').waitFor({ state: 'hidden' });
  assert.equal(await display.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('[data-sp-view=overview]').getAttribute('aria-pressed'), 'true');
  const beneathLive = await state();
  await display.click();
  await waitLive(beneathLive.frames);
  await display.click();
  await restored(beneathLive);
  assert.equal(await page.locator('[data-sp-view=overview]').getAttribute('aria-pressed'), 'true');
  await page.locator('[data-sp-action=workbench]').click();
  await page.locator('.scene-presentation').waitFor({ state: 'hidden' });
  await restored(initial);
  check(phase, { overviewActive: true, priorThemeRestored: true, priorWorkbenchSceneRestored: true });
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
