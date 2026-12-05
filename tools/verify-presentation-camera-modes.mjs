// Real display entry with a synthetic tileset extent and an isolated candidate service.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Cartesian3 } from 'cesium';

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:5317').origin;
assert.equal(new URL(origin).hostname, '127.0.0.1');
assert.notEqual(new URL(origin).port, '5289');
const output = resolve(process.env.CAMERA_MODES_OUT || 'output/display-views-machinery-20261205/camera-modes');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || join(homedir(),
  '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const report = { browser: browser.version(), origin, checks: [], pageErrors: [], businessWrites: [], passed: false };
const model = Cartesian3.fromDegrees(121, 31, 25);
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
page.on('pageerror', error => report.pageErrors.push(String(error)));
await page.route('**/*', async route => {
  const url = new URL(route.request().url()), path = url.pathname;
  if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
  if (url.origin !== origin) return route.abort();
  if (path.startsWith('/__basemap/')) return route.fulfill({ contentType: 'image/png', body: pixel });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) {
    if (path !== '/__library/view') report.businessWrites.push(path);
    return route.fulfill({ json: { ok: true } });
  }
  if (path === '/__library/records') return route.fulfill({ json: { problems: [], records: [{
    version: 1, id: 'camera-photo', kind: '3D Tiles', name: '合成相机范围', visible: true, files: {},
    settings: { url: origin + '/camera-test/tileset.json' }, createdAt: '2026-12-05', updatedAt: '2026-12-05',
  }] } });
  if (path === '/camera-test/tileset.json') return route.fulfill({ json: { asset: { version: '1.1' }, geometricError: 0,
    root: { boundingVolume: { sphere: [model.x, model.y, model.z, 20] }, geometricError: 0, refine: 'REPLACE' } } });
  return route.continue();
});
const open = () => page.locator('#returnScenePresentation').click();
const close = () => page.locator('[data-sp-action="workbench"]').click();
async function snapshot() {
  return page.evaluate(() => {
    const { scene, camera } = window.__managementWorkspace.viewer;
    const xyz = v => [v.x, v.y, v.z];
    return { mode: scene.mode, position: xyz(camera.positionWC), local: xyz(camera.position), up: xyz(camera.up),
      direction: xyz(camera.direction), frustum: Array.from({ length: 16 }, (_, i) => camera.frustum.projectionMatrix[i]),
      halfWidth: camera.frustum.right ?? null };
  });
}
function error(a, b) { return Math.max(...a.map((v, i) => Math.abs(v - b[i]))); }
try {
  await page.goto(origin + '/?screen=display', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__managementWorkspace?.safety.options.getImports().some(i => i.id === 'camera-photo'));
  await close();
  for (const [mode, label] of [[2, '2D'], [1, 'Columbus']]) {
    await page.evaluate(async mode => {
      const { scene, camera } = window.__managementWorkspace.viewer;
      if (mode === 2) scene.morphTo2D(0); else scene.morphToColumbusView(0);
      camera.setView({ destination: camera.position.constructor.fromDegrees(100, 26, 6100), orientation: { heading: .2, pitch: -1.2, roll: 0 } });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, mode);
    const before = await snapshot(); assert.equal(before.mode, mode);
    await open(); await page.locator('[data-sp-view="overview"]').click();
    await page.waitForTimeout(1200);
    const framed = await snapshot(); assert.ok(error(before.local, framed.local) > 1000, 'theme must move the actual camera');
    await close(); const after = await snapshot();
    const measured = { positionError: error(before.position, after.position), upError: error(before.up, after.up),
      directionError: error(before.direction, after.direction), projectionError: error(before.frustum, after.frustum),
      halfWidthBefore: before.halfWidth, halfWidthAfter: after.halfWidth };
    report.checks.push({ mode: label, ...measured });
    assert.equal(after.mode, mode); assert.ok(measured.positionError < 1e-6 && measured.upError < 1e-10 &&
      measured.directionError < 1e-10 && measured.projectionError < 1e-10); assert.equal(before.halfWidth, after.halfWidth);
  }
  await open();
  await page.evaluate(() => {
    const { scene } = window.__managementWorkspace.viewer;
    scene.morphTo2D(1.0);
    document.querySelector('[data-sp-view="overview"]').click();
    if (scene.mode !== 0) throw Error('fixture missed the active morph');
  });
  await page.waitForFunction(() => window.__managementWorkspace.viewer.scene.mode === 2 &&
    document.querySelector('[data-sp-view="overview"]').getAttribute('aria-pressed') === 'true');
  await page.waitForTimeout(1050);
  const afterMorph = await snapshot(); assert.ok(afterMorph.halfWidth < 200, 'queued theme must reach the synthetic photo after morph');
  report.checks.push({ mode: 'click-during-morph', halfWidth: afterMorph.halfWidth });
  await page.evaluate(() => {
    const { scene } = window.__managementWorkspace.viewer;
    scene.morphToColumbusView(.8); document.querySelector('[data-sp-action="workbench"]').click();
    if (scene.mode !== 0) throw Error('fixture missed exit during active morph');
  });
  await page.waitForFunction(() => window.__managementWorkspace.viewer.scene.mode === 1 && !document.body.classList.contains('scene-presentation-open'));
  const returned = await snapshot();
  await page.waitForTimeout(1100);
  assert.ok(error(returned.position, (await snapshot()).position) < 1e-6);
  await open();
  assert.equal(await page.locator('[data-sp-view][aria-pressed="true"]').count(), 0);
  report.checks.push({ mode: 'exit-during-morph', restoredMode: returned.mode });
  assert.deepEqual(report.businessWrites, []); assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (err) { report.error = String(err.stack || err); process.exitCode = 1; }
finally { await browser.close(); await mkdir(output, { recursive: true }); await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report)); }
