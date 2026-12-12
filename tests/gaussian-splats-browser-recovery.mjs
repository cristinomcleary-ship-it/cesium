// Run with Node's --experimental-transform-types, PLAYWRIGHT_MODULE and optional CHROME_PATH.
// A temporary server, generated input, synthetic actors and a real WebGL Cesium viewer.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { once } from 'node:events';
import { build } from 'esbuild';
import { createGaussianSplatsMiddleware } from '../server/gaussianSplats.ts';
import { setManagementActor } from '../server/management/actorContext.ts';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const cesium = resolve('node_modules/cesium/Build/Cesium');
const folder = resolve('output/gaussian-browser-tests');
await mkdir(folder, { recursive: true });
const storageRoot = await mkdtemp(join(folder, 'synthetic-'));
const { middleware } = createGaussianSplatsMiddleware({ storageRoot, requireActor: true });
const bundle = await build({
  entryPoints: ['src/gaussianSplats/controller.ts'], bundle: true, write: false, outfile: 'controller.js',
  format: 'iife', globalName: 'SplatApp', plugins: [{ name: 'browser-cesium', setup(builder) {
    builder.onResolve({ filter: /^cesium$/ }, () => ({ path: 'cesium', namespace: 'browser' }));
    builder.onLoad({ filter: /.*/, namespace: 'browser' }, () => ({ contents: 'module.exports = window.Cesium;' }));
  } }],
});
const bundleAssets = new Map(bundle.outputFiles.map(file => [file.path.split(/[\\/]/).pop(), file.contents]));
let actor = { id: 'editor', permissions: ['resource', 'models'] };
let failNextRoot = false;
const requests = [], errors = [];
const types = { '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  try {
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><html><head><link rel="icon" href="data:,"><link rel="stylesheet" href="/Widgets/widgets.css">
        <link rel="stylesheet" href="/controller.css"><style>#map{width:720px;height:540px}#panel{width:400px}</style></head>
        <body><div id="map"></div><div id="panel"></div><script>window.CESIUM_BASE_URL = '/';</script>
        <script src="/Cesium.js"></script><script src="/controller.js"></script></body></html>`);
      return;
    }
    if (path.startsWith('/__gaussian-splats/')) {
      requests.push({ path: req.url, method: req.method, revision: req.headers['if-match'], actor: req.headers['x-cesium-expected-actor'] });
      if (failNextRoot && path.endsWith('tileset.json')) {
        failNextRoot = false; res.writeHead(503); res.end('fixture offline'); return;
      }
      setManagementActor(req, actor, () => actor);
      await middleware(req, res, () => { res.writeHead(404); res.end(); });
      return;
    }
    const asset = bundleAssets.get(path.slice(1));
    if (!asset && !/^\/(?:Cesium\.js|(?:Assets|Workers|Widgets|ThirdParty)\/[a-zA-Z0-9_.\/-]+)$/.test(path)) {
      res.writeHead(404); res.end(); return;
    }
    const data = asset ?? await readFile(join(cesium, path.slice(1)));
    res.setHeader('Content-Type', types[extname(path)] ?? 'application/octet-stream');
    res.end(data);
  } catch (error) {
    errors.push(String(error)); res.writeHead(500); res.end();
  }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 450)); });
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin);
  await page.evaluate(() => {
    window.viewer = new Cesium.Viewer('map', { baseLayer: false, baseLayerPicker: false, geocoder: false, timeline: false,
      animation: false, sceneModePicker: false, navigationHelpButton: false, infoBox: false, fullscreenButton: false,
      homeButton: false, skyBox: false, skyAtmosphere: false, requestRenderMode: false });
    window.context = { projectId: 'safety:project', actorId: 'editor', canEdit: true, canImportLocal: false };
    window.messages = []; window.tileErrors = []; window.applied = {}; window.tiles = 0;
    viewer.scene.renderError.addEventListener((_, error) => tileErrors.push(String(error)));
    viewer.scene.primitives.primitiveAdded.addEventListener(item => {
      if (!(item instanceof Cesium.Cesium3DTileset)) return;
      item.tileFailed.addEventListener(error => tileErrors.push(String(error.message)));
      item.tileVisible.addEventListener(() => { tiles++; });
    });
    window.gs = new SplatApp.GaussianSplatsController({
      deferRestore: true,
      viewer, root: document.getElementById('panel'), getContext: () => context, getOverrides: () => applied,
      onVisibilityChange: (id, visible) => { applied['gaussian-splat:' + id] = visible; },
      toast: message => messages.push(message),
    });
    window.field = name => document.querySelector('[data-gs="' + name + '"]');
    window.items = () => gs.getDisplayItems();
  });
  assert.equal(requests.length, 0, 'automatic loading waits for the initial scene');
  await page.evaluate(async () => {
    await gs.open(); // an explicit visit is allowed even before background restoration
    gs.resumeRestore();
    gs.resumeRestore();
    if (gs.refreshing) await gs.refreshing;
  });
  assert.equal(requests.filter(r => r.path === '/__gaussian-splats/records').length, 1);
  const count = 1024, buffer = Buffer.alloc(count * 32);
  for (let n = 0; n < count; n++) {
    const at = n * 32;
    buffer.writeFloatLE((n % 32) / 3, at); buffer.writeFloatLE(Math.floor(n / 32) / 3, at + 4);
    buffer.writeFloatLE((n % 7) / 8, at + 8);
    for (const offset of [12, 16, 20]) buffer.writeFloatLE(0.18, at + offset);
    buffer.set([235, 100, 44, 245, 255, 128, 128, 128], at + 24);
  }
  const upload = async mode => {
    await page.locator('[data-gs="file"]').setInputFiles({ name: mode + '.splat', mimeType: 'application/octet-stream', buffer });
    await page.selectOption('[data-gs="placement"]', mode);
    await page.evaluate(() => field('uploadBtn').click());
  };
  const waitFor = async condition => {
    try { await page.waitForFunction(condition, null, { timeout: 20000 }); }
    catch (error) {
      console.error(await page.evaluate(() => ({ messages, tileErrors, tiles, items: items(), status: field('status').textContent })), errors);
      throw error;
    }
  };
  assert.equal(await page.evaluate(() => field('localSection').hidden), true);
  failNextRoot = true;
  await upload('customGeo');
  await waitFor(() => !gs.isBusy && items()[0]?.detail.includes('加载失败'));
  assert.ok(requests.find(item => item.method === 'PATCH' && item.revision && item.actor === 'editor'));
  const id = await page.evaluate(() => items()[0].id);
  await page.evaluate(() => { window.card = document.querySelector('.gs-item'); return Promise.all([gs.open(), gs.open()]); });
  await waitFor(() => items()[0]?.available);
  assert.equal(requests.filter(item => item.path.endsWith('tileset.json')).length, 2);
  assert.equal(await page.evaluate(() => card === document.querySelector('.gs-item')), true);
  await page.evaluate(() => { gs.locateRecord(items()[0].id); });
  await waitFor(() => tiles > 0);
  assert.ok(requests.some(item => item.path.endsWith('.glb')));
  console.log('PASS real WebGL tile, recover failed root and deduplicate retries');

  await page.evaluate(() => gs.editRecord(items()[0].id));
  await waitFor(() => gs.isPoseEditorOpen);
  await page.locator('[data-photogrammetry="east"]').fill('3.25');
  await page.evaluate(async () => {
    const response = await fetch('/__gaussian-splats/records/' + items()[0].id, {
      method: 'PATCH', headers: { 'X-Cesium-Library': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ visible: true }),
    });
    if (!response.ok) throw new Error('concurrent update failed ' + response.status);
    document.querySelector('[data-photo-action="save"]').click();
  });
  await waitFor(() => document.querySelector('[data-photogrammetry="status"]').textContent.includes('刷新列表'));
  assert.equal(await page.locator('[data-photogrammetry="east"]').inputValue(), '3.25');
  await page.evaluate(async () => { gs.cancelPoseEditor(); await gs.synchronize(); gs.editRecord(items()[0].id); });
  await page.locator('[data-photogrammetry="east"]').fill('1.25');
  await page.evaluate(() => document.querySelector('[data-photo-action="save"]').click());
  await waitFor(() => !gs.isPoseEditorOpen);
  assert.equal(await page.evaluate(() => gs.records.get(items()[0].id).matrix.length), 16);
  console.log('PASS concurrent-edit conflict keeps typed value and fresh save persists');

  await upload('mapPick');
  await waitFor(() => !!document.querySelector('.gs-pick-banner'));
  await page.keyboard.press('Escape');
  await waitFor(() => items().length === 2 && items().every(item => item.available));
  const budgets = await page.evaluate(() => [...gs.tilesets.values()].map(item => item.cacheBytes));
  assert.deepEqual(budgets, [256 * 1024 ** 2, 256 * 1024 ** 2]);
  const writes = () => requests.filter(request => request.method !== 'GET').length;
  const before = writes();
  await page.evaluate(() => {
    gs.setRecordVisible(items()[0].id, false);
    gs.setSuspended(true);
    if ([...gs.tilesets.values()].some(item => item.show)) throw new Error('suspension failed');
    gs.setSuspended(false);
  });
  assert.deepEqual(await page.evaluate(() => [...gs.tilesets.values()].map(item => item.cacheBytes)), [0, 512 * 1024 ** 2]);
  assert.equal(writes(), before);
  actor = { id: 'reader', permissions: ['models'] };
  await page.evaluate(() => {
    window.oldTiles = [...gs.tilesets.values()];
    window.context = { ...context, actorId: 'reader', canEdit: false };
    window.applied = {};
    gs.syncContext();
    if (items().length || oldTiles.some(item => !item.isDestroyed())) throw new Error('old scene retained');
  });
  await waitFor(() => items().length === 2 && items().every(item => item.available));
  assert.equal(await page.evaluate(() => items().every(item => item.visible && !item.canEdit) && field('fileSection').hidden
    && field('urlSection').hidden && !gs.isPoseEditorOpen), true);
  assert.equal(await page.evaluate(() => gs.removeRecord(items()[0].id)), false);
  assert.equal(writes(), before);
  await page.evaluate(() => { window.context = null; gs.syncContext(); });
  assert.equal(await page.evaluate(() => gs.tilesets.size + items().length + document.querySelectorAll('.gs-item').length), 0);
  console.log('PASS Esc fallback, cache budgets, AR suspend/restore, personal visibility, actor isolation and revoke');

  actor = { id: 'editor', permissions: ['resource', 'models'] };
  await page.evaluate(() => { window.context = { projectId: 'safety:project', actorId: 'editor', canEdit: true, canImportLocal: false }; gs.syncContext(); });
  await waitFor(() => items().length === 2 && items().every(item => item.available));
  page.on('dialog', dialog => dialog.accept());
  assert.equal(await page.evaluate(id => gs.removeRecord(id), id), true);
  assert.ok(requests.find(item => item.method === 'DELETE' && item.actor === 'editor' && item.revision));
  assert.equal(await page.evaluate(() => items().length), 1);
  console.log('PASS revision-bound removal');

  // Hold just this POST before it reaches storage, so cancellation has a deterministic window.
  const interception = Promise.withResolvers();
  const uploadPattern = '**/__gaussian-splats/import?*';
  await page.route(uploadPattern, route => interception.resolve(route));
  await upload('native');
  const stalled = await Promise.race([interception.promise, page.waitForTimeout(5000).then(() => null)]);
  assert.ok(stalled);
  await page.evaluate(() => field('cancelImport').click());
  await waitFor(() => !gs.isBusy && field('status').textContent.includes('已取消导入'));
  await stalled.abort(); await page.unroute(uploadPattern);
  assert.equal(await page.evaluate(() => items().length), 1);
  await page.evaluate(() => { gs.options.reserveCamera = () => () => false; });
  await upload('native');
  await waitFor(() => !gs.isBusy && items().length === 2 && items().every(item => item.available));
  assert.equal(await page.evaluate(() => {
    const record = [...gs.records.values()].find(item => item.stats.preserveNative);
    return !!record && Cesium.Matrix4.equals(gs.tilesets.get(record.id).modelMatrix, Cesium.Matrix4.IDENTITY);
  }), true);
  console.log('PASS cancel pending upload, then explicitly preserve native coordinates');

  const batch = await page.evaluate(() => {
    gs.setSuspended(true);
    const list = field('list'), source = gs.records.values().next().value;
    for (let n = 0; n < 100; n++) gs.records.set('row' + n, { ...source, id: 'row' + n, name: 'row' + n, visible: false });
    gs.renderList();
    const nodes = [...list.querySelectorAll('.gs-item')];
    const focused = nodes[2].querySelector('button');
    focused.focus(); list.scrollTop = 80;
    const top = list.scrollTop;
    const render = gs.renderList.bind(gs);
    let passes = 0;
    gs.renderList = () => { passes++; render(); };
    const observer = new MutationObserver(() => {});
    observer.observe(list, { childList: true });
    const overrides = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['gaussian-splat:row' + i, true]));
    gs.applyVisibility(overrides); gs.applyVisibility(overrides);
    const changes = observer.takeRecords().length;
    observer.disconnect(); gs.renderList = render;
    return [passes, changes, nodes.length, nodes.every((node, n) => node === list.children[n]), document.activeElement === focused, list.scrollTop === top];
  });
  assert.deepEqual(batch, [1, 0, 102, true, true, true]);
  console.log('PASS batch of 100 visibility changes, 1 list pass, 0 card replacements, focus and scroll retained');

  // Delay already-parsed candidates, including operations that cannot be stopped by cancelling a network request.
  await page.evaluate(() => {
    window.originalFromUrl = Cesium.Cesium3DTileset.fromUrl;
    window.delayed = [];
    Cesium.Cesium3DTileset.fromUrl = async (...args) => {
      const candidate = await originalFromUrl(...args);
      return new Promise(resolve => delayed.push({ candidate, finish: () => resolve(candidate) }));
    };
    gs.setSuspended(false);
  });
  await waitFor(() => delayed.length >= 2);
  assert.equal(await page.evaluate(() => delayed.length), 2);
  await page.evaluate(() => {
    window.context = null; gs.syncContext();
    Cesium.Cesium3DTileset.fromUrl = originalFromUrl;
    delayed.forEach(item => item.finish());
  });
  await waitFor(() => gs.running === 0 && delayed.every(item => item.candidate.isDestroyed()));
  assert.equal(await page.evaluate(() => gs.tilesets.size + gs.loads.size), 0);
  console.log('PASS concurrent roots limited to two, stale candidates released on logout');
  await page.evaluate(() => { gs.destroy(); viewer.destroy(); });
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => tileErrors), []);
} finally {
  await browser?.close();
  server.closeAllConnections(); server.close();
}
