// Compare the unchanged desktop build and a candidate with identical read-only
// project APIs. Never copy production data or forward a mutating request.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
const output = resolve(process.env.STARTUP_OUT || 'output/display-cad-startup-20261203');
const candidate = resolve(process.env.CANDIDATE_BUILD || join(output, 'build'));
const backendPort = Number(process.env.STARTUP_READONLY_PORT || 5289);
assert(Number.isSafeInteger(backendPort) && backendPort > 0 && backendPort <= 65535);
const baseline = resolve('dist'), upstream = 'http://127.0.0.1:' + backendPort;
const port = Number(process.env.STARTUP_PORT || 5305), base = `http://127.0.0.1:${port}`;
// Optional test-only view: keep baseline/candidate views identical even when the
// baseline's initialization-roundoff bug prevents its saved view from restoring.
const controlledView = process.env.STARTUP_COMPARE_VIEW === 'initial' ? {
  position: [-5169952.778399037,19294526.44171708,13962242.763696924],
  direction: [.21166515012732942,-.7899450944668871,-.5754864133489825],
  up: [.14894684397245797,-.5558771893322487,.8178113401333609],
} : undefined;
const report = { classification: 'same-project-read-only-compiled-startup', runs: [], blockedWrites: [], pageErrors: [], productionWritesForwarded: 0, productionDataCopied: false,
  controlledInitialView: Boolean(controlledView),
  buildHashes: { baseline: createHash('sha256').update(await readFile(join(baseline,'index.html'))).digest('hex'), candidate: createHash('sha256').update(await readFile(join(candidate,'index.html'))).digest('hex') } };
let stage = baseline, browser;
await mkdir(output, { recursive: true });
const save = () => writeFile(join(output, 'startup-readonly.json'), JSON.stringify(report, null, 2));
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, base).pathname;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    report.blockedWrites.push({ method: req.method, path: pathname });
    res.writeHead(req.method === 'PUT' && pathname === '/__library/view' ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end('{}'); return;
  }
  if (/^\/(?:__|models\/|machinery\/|cesium\/|sqljs\/)/.test(pathname)) {
    const headers = { ...req.headers, host: '127.0.0.1:' + backendPort }; delete headers.origin; delete headers.referer;
    const call = request(new URL(req.url, upstream), { method: req.method, headers }, reply => {
      if (controlledView && pathname === '/__library/records' && reply.statusCode === 200) {
        const chunks = []; reply.on('data', chunk => chunks.push(chunk));
        reply.on('end', () => {
          const listing = JSON.parse(Buffer.concat(chunks).toString());
          listing.view = { ...listing.view, ...controlledView };
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(listing));
        });
        return;
      }
      res.writeHead(reply.statusCode, reply.headers); reply.pipe(res);
    });
    call.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on('close', () => call.destroy()); call.end(); return;
  }
  const target = resolve(stage, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!target.startsWith(stage + sep)) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(target);
    res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' })[extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
try {
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  const modulePath = process.env.PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', args: ['--use-gl=angle', '--use-angle=d3d11'] });
  const requestedModes = process.env.STARTUP_MODES?.split(',');
  if (requestedModes) assert(requestedModes.length && requestedModes.every(mode => mode === 'baseline' || mode === 'candidate'));
  for (let round = 0; round < Number(process.env.STARTUP_ROUNDS || 3); round++) for (const mode of requestedModes || (round % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'])) {
    stage = mode === 'baseline' ? baseline : candidate;
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push({ mode, round, error: error.message }));
    await page.addInitScript(() => {
      window.__startupProbe = { longTasks: [], sceneAt: null, contextAt: null, settledAt: null, pipelineAt: null };
      try { new PerformanceObserver(list => window.__startupProbe.longTasks.push(...list.getEntries().map(e => ({ start: e.startTime, duration: e.duration })))).observe({ type: 'longtask', buffered: true }); } catch {}
      const observe = () => {
        const p = window.__startupProbe;
        if (!p.sceneAt && document.querySelector('.scene-presentation:not([hidden])')) p.sceneAt = performance.now();
        const projectLabel = document.querySelector('.scene-presentation')?.getAttribute('aria-label');
        if (!p.contextAt && projectLabel?.startsWith('工程数字孪生展示大屏 · ') && projectLabel !== '工程数字孪生展示大屏 · 当前工程') p.contextAt = performance.now();
        const status = document.querySelector('#libraryStatus')?.textContent || '';
        if (!p.settledAt && /已保存到本机/.test(status)) p.settledAt = performance.now();
        if (!p.pipelineAt && [...document.querySelectorAll('[data-sp-object]')].some(el => el.textContent.includes('地下管线') && !el.disabled)) p.pipelineAt = performance.now();
      };
      new MutationObserver(observe).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await page.goto(base + '/?screen=display', { waitUntil: 'domcontentloaded', timeout: 120000 });
    try {
      await page.waitForFunction(() => window.__startupProbe.settledAt, undefined, { timeout: 120000 });
    } catch (error) {
      report.unfinished = await page.evaluate(() => ({
        status: document.querySelector('#libraryStatus')?.textContent,
        display: document.querySelector('[data-sp-state]')?.textContent,
        rendererError: document.querySelector('.cesium-widget-errorPanel')?.textContent,
        sceneAt: window.__startupProbe.sceneAt, contextAt: window.__startupProbe.contextAt,
      }));
      throw error;
    }
    await page.waitForTimeout(1500);
    const result = await page.evaluate(async () => {
      const canvas = document.querySelector('.cesium-widget canvas'), gl = canvas.getContext('webgl2'), extension = gl.getExtension('WEBGL_debug_renderer_info');
      const gaps = []; let previous;
      await new Promise(resolve => { const tick = now => { if (previous) gaps.push(now - previous); previous = now; if (gaps.length < 90) requestAnimationFrame(tick); else resolve(); }; requestAnimationFrame(tick); });
      gaps.sort((a,b) => a-b);
      return { ...window.__startupProbe, renderer: gl.getParameter(extension.UNMASKED_RENDERER_WEBGL), status: document.querySelector('#libraryStatus')?.textContent,
        directory: document.querySelector('[data-role="display-count"]')?.textContent,
        categories: [...document.querySelectorAll('.sp-visibility-row')].map(el => el.textContent),
        frames: { median: gaps[45], p95: gaps[85] },
        scriptBytes: performance.getEntriesByType('resource').filter(e => /\.js(?:\?|$)/.test(e.name)).reduce((n,e) => n + e.decodedBodySize, 0) };
    });
    assert.match(result.renderer, /NVIDIA.*RTX 4080/);
    assert(!/需展开重试/.test(result.status), result.status);
    if (round === 0) await page.screenshot({ path: join(output, `startup-${mode}.png`), timeout: 30000 });
    if (mode === 'candidate' && round === 0 && process.env.CHECK_DISPLAY_VIEWS === '1') {
      assert.equal(await page.locator('[data-sp-basemap]').inputValue(), 'satellite');
      const readCounts = () => page.locator('.sp-visibility-row').evaluateAll(rows =>
        Object.fromEntries(rows.map(row => [row.querySelector('span').textContent,
          row.querySelector('b').textContent.split('/').map(value => Number(value.replaceAll(',', '').trim()))])));
      const before = await readCounts();
      result.views = {};
      for (const [view, visible] of [
        ['pipelines', ['地下管线', '工程模型']], ['machinery', ['实景模型', '施工机械']], ['overview', ['实景模型', '工程模型']],
      ]) {
        await page.locator(`[data-sp-view="${view}"]`).click();
        await page.waitForFunction(view => document.querySelector(`[data-sp-view="${view}"]`)?.getAttribute('aria-pressed') === 'true', view);
        const counts = await readCounts();
        for (const [category, [shown, total]] of Object.entries(counts)) {
          if (!['工程模型', '实景模型', '地下管线', '施工机械'].includes(category)) assert.deepEqual(counts[category], before[category]);
          else if (!visible.includes(category)) assert.equal(shown, 0, category);
          else assert(shown >= before[category][0] && shown <= total, category);
        }
        result.views[view] = counts;
        await page.waitForTimeout(1200);
        await page.screenshot({ path: join(output, `view-${view}.png`), timeout: 30000 });
      }
      await page.locator('[data-sp-action="workbench"]').click();
      await page.locator('#returnScenePresentation').click();
      assert.deepEqual(await readCounts(), before);
    }
    await page.locator('.sp-scene-actions [data-sp-action="display"]').click();
    const cad = page.locator('details[data-category="CAD 图纸"]').first();
    if (await cad.getAttribute('open') === null) await cad.locator(':scope > summary').click();
    const button = cad.locator('[data-display-id]:not(.is-hidden) [data-action="item-visibility"]').last();
    assert(await button.count(), 'The representative project must contain a visible CAD');
    const cadToggles = await button.evaluate(async first => {
      const id = first.closest('[data-display-id]').dataset.displayId;
      const rows = () => [...document.querySelectorAll('[data-display-id]')].find(row => row.dataset.displayId === id);
      const originalHidden = rows().classList.contains('is-hidden'), samples = [];
      for (let n = 0; n < 20; n++) {
        const start = performance.now(); rows().querySelector('[data-action="item-visibility"]').click(); const handlerMs = performance.now() - start;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        samples.push({ handlerMs, frameMs: performance.now() - start });
      }
      if (rows().classList.contains('is-hidden') !== originalHidden) throw new Error('CAD toggle changed its final visibility');
      return samples;
    });
    report.runs.push({ mode, round, ...result, cadToggles }); await save();
    console.log(JSON.stringify({ mode, round, sceneAt: result.sceneAt, contextAt: result.contextAt, settledAt: result.settledAt, pipelineAt: result.pipelineAt, frames: result.frames }));
    await context.close();
  }
  assert.deepEqual(report.pageErrors, []);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack); process.exitCode = 1; }
finally { await save(); await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
