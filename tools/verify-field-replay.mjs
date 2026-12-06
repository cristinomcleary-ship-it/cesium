/** Read-only synthetic contexts exercise the normal history panels, local IndexedDB and real Cesium viewers. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

const output = resolve(process.env.FIELD_REPLAY_OUT || 'output/field-replay');
await mkdir(output, { recursive: true });
const isolatedData = await mkdtemp(join(output, 'test-data-'));
for (const key of ['CESIUM_DATA_DIR', 'CESIUM_MANAGEMENT_DATA_DIR', 'CESIUM_SAFETY_DATA_DIR']) process.env[key] = isolatedData;
const require = createRequire(import.meta.url);
const server = await createServer({ cacheDir: '.vite/field-replay-acceptance', server: { host: '127.0.0.1', port: 5571, strictPort: true, hmr: false, watch: null,
  fs: { allow: [process.cwd(), dirname(dirname(require.resolve('cesium/package.json'))), dirname(dirname(require.resolve('vite/package.json')))] } },
  plugins: [{ name: 'field-replay-test-page', configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== '/__field-replay') return next();
      res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px sans-serif}#map{height:200px}#ui{padding:8px}</style><div id="map"></div><div id="ui"></div><script type="module" src="/tools/fixtures/field-replay.ts"></script>');
    });
  } }] });
const report = { checks: [], pageErrors: [], requestErrors: [], writes: [], synthetic: true };
let browser, page;
try {
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || join(homedir(),
    '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
  browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_EXECUTABLE ? undefined : 'msedge',
    executablePath: process.env.BROWSER_EXECUTABLE, args: ['--use-gl=angle', '--use-angle=d3d11'] });
  const context = await browser.newContext({ viewport: { width: 1200, height: 850 } });
  page = await context.newPage(); page.setDefaultTimeout(25000); page.on('pageerror', e => report.pageErrors.push(e.message));
  page.on('console', message => { if (message.type() === 'error') console.log('console', message.text().slice(0, 250)); });
  page.on('response', response => { if (response.status() >= 400) report.requestErrors.push([new URL(response.url()).pathname, response.status()]); });
  page.on('requestfailed', request => report.requestErrors.push([new URL(request.url()).pathname, request.failure()?.errorText]));
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
    if (url.origin !== origin) return route.abort();
    if (!['GET', 'HEAD'].includes(request.method())) { report.writes.push(url.pathname); return route.abort(); }
    if (url.pathname === '/__management/positioning') return route.fulfill({ json: { projectId: 'test-project', schemaVersion: 1,
      enabled: true, devices: [], serverTime: new Date().toISOString() } });
    return route.continue();
  });
  const pose = action => page.locator(`[data-pose-action="${action}"]`);
  const dialog = page.locator('dialog.field-replay'), field = value => dialog.locator(`[data-replay="${value}"]`);
  const mainState = () => page.evaluate(() => {
    const { viewer, state } = window.probe;
    const { x, y, z } = viewer.camera.positionWC;
    return JSON.stringify([x, y, z, viewer.scene.mode, viewer.imageryLayers.length, state]);
  });
  console.log('Opening replay fixture', origin);
  await page.goto(origin + '/__field-replay', { waitUntil: 'commit', timeout: 60000 });
  await page.waitForFunction(() => window.probe, undefined, { timeout: 90000 });
  console.log('Checking machine history');
  await pose('track').click(); await page.getByText('所选时段没有可回放的记录。', { exact: false }).waitFor();
  assert.equal(await dialog.locator('canvas').count(), 0); await field('close').click();
  await pose('start').click(); await page.waitForTimeout(650); await page.evaluate(() => window.probe.moveMachine(1)); await page.waitForTimeout(600);
  await page.evaluate(() => window.probe.moveMachine(2)); await pose('stop').click(); const mainBefore = await mainState();
  await pose('track').click(); await dialog.locator('canvas').waitFor(); await page.waitForFunction(() => window.probe.capture.replay.frames.length === 3);
  const mapInfo = await page.evaluate(() => {
    const { viewer } = window.probe.capture.replay, gl = viewer.scene.context._gl, info = gl.getExtension('WEBGL_debug_renderer_info');
    return { mode: viewer.scene.mode, layers: viewer.imageryLayers.length, lines: viewer.entities.values.filter(e => e.polyline).length,
      renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '' };
  });
  assert.equal(mapInfo.mode, 2); assert.equal(mapInfo.lines, 1); assert.equal(mapInfo.layers, 1); report.gpu = mapInfo.renderer;
  await field('play').click(); await field('play').click(); assert.equal(await field('play').innerText(), '播放');
  await field('speed').selectOption({ label: '4×' }); await field('play').click(); await page.waitForFunction(() => window.probe.capture.replay.index === 2);
  await field('seek').focus(); await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight');
  assert.match(await field('detail').innerText(), /120\.0010000/);
  await page.screenshot({ path: join(output, 'machine-map.png') });
  await page.keyboard.press('Escape'); assert.equal(await dialog.count(), 0); assert.equal(await mainState(), mainBefore);
  report.checks.push('Machine map: empty, 3 recorded poses, active imagery, route, time, speed, seek, Escape restoration');
  await pose('pose').click(); await dialog.locator('canvas').waitFor(); await field('next').click();
  await page.waitForFunction(() => window.probe.capture.replay.models?.getRenderState('replay')?.displayedState.placement.heading === 35);
  assert.equal(await page.evaluate(() => window.probe.capture.replay.viewer.scene.mode), 3);
  await page.waitForFunction(() => window.probe.capture.replay.viewer.scene.primitives.length > 0);
  await page.screenshot({ path: join(output, 'machine-pose.png') });
  await page.evaluate(() => { const p = window.probe; p.capture.setContext({ ...p.captureContext, canView: false }, 'test-crane', true, true); });
  assert.equal(await dialog.count(), 0); assert.equal(await mainState(), mainBefore);
  report.checks.push('Isolated 3D machinery uses recorded source heading and real model, permission loss releases it');
  await page.evaluate(() => window.probe.showGuard());
  const guardButton = page.locator('[data-action="guard-track-replay"]');
  await guardButton.click(); await page.getByText('所选时段没有本账号', { exact: false }).waitFor(); await field('close').click();
  await page.evaluate(() => { const p = window.probe; p.feedGuard(0, 'simulated'); p.feedGuard(1); p.feedGuard(2); });
  await guardButton.click(); await dialog.locator('canvas').waitFor();
  assert.match(await field('index').innerText(), /1 \/ 2/); await field('next').click(); assert.match(await field('detail').innerText(), /实测.*test-device/);
  await page.screenshot({ path: join(output, 'guard-track.png') });
  await page.evaluate(() => {
    const p = window.probe; p.panel.setContext({ ...p.panelContext, actorId: 'other-operator' }); p.panel.openDefinition('guard', p.guardId);
  });
  assert.equal(await dialog.count(), 0); await guardButton.click(); await page.getByText('所选时段没有本账号', { exact: false }).waitFor(); await field('close').click();
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.probe);
  await page.evaluate(() => window.probe.showGuard()); await guardButton.click(); await dialog.locator('canvas').waitFor();
  assert.match(await field('index').innerText(), /1 \/ 2/);
  await field('from').fill('2099-01-01T00:00'); await dialog.getByText('筛选记录').click();
  await page.getByText('所选时段没有本账号', { exact: false }).waitFor(); assert.equal(await dialog.locator('canvas').count(), 0);
  report.checks.push('Guard map: validated measured points only, IndexedDB after reload, actor isolation, time filter, no invented history');
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.writes, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error?.stack || error);
  if (page) {
    report.stage = await page.locator('body').getAttribute('data-stage', { timeout: 1000 }).catch(() => '');
    report.pageText = (await page.locator('body').innerText({ timeout: 1000 }).catch(() => '')).slice(-700);
  }
  process.exitCode = 1;
} finally {
  await browser?.close(); await server.close(); await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(report);
}
