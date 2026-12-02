import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require(`${process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES}/playwright`)); }
const baseline = execFileSync('git', ['show', 'baseline-20261202-b0faee2:src/sceneDisplayPanel.ts'], { encoding: 'utf8' });
const bundles = await Promise.all([['Baseline', baseline], ['Candidate', undefined]].map(async ([name, contents]) => {
  const bundle = await build({
    ...(contents ? { stdin: { contents, resolveDir: `${process.cwd()}/src`, loader: 'ts' } }
      : { stdin: { contents: 'export { SceneDisplayPanel } from "./src/sceneDisplayPanel.ts";', resolveDir: process.cwd(), loader: 'ts' } }),
    bundle: true, write: false, format: 'iife', globalName: name, loader: { '.css': 'empty' },
  });
  return bundle.outputFiles[0].text;
}));
const server = http.createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><main id="host" style="width:400px;height:700px"></main>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage(), errors = [];
page.on('pageerror', error => errors.push(String(error)));
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  for (const content of bundles) await page.addScriptTag({ content });
  const results = await page.evaluate(() => {
    const rows = Array.from({ length: 1500 }, (_, i) => ({ id: `layer:${i}`, name: `CAD ${i}`, category: i < 1000 ? 'CAD 图纸' : '工程模型', visible: true, locate() {} }));
    const originalCreate = document.createElement.bind(document);
    let creates = 0;
    document.createElement = (...args) => { creates++; return originalCreate(...args); };
    const measurements = [];
    for (let round = 0; round < 5; round++) for (const name of round % 2 ? ['Candidate', 'Baseline'] : ['Baseline', 'Candidate']) {
      const applied = [];
      const panel = new window[name].SceneDisplayPanel(document.querySelector('#host'), { onApply: (...args) => applied.push(args) });
      panel.setContext(`measurement-${name}-${round}`, 'owner', rows);
      const row = document.querySelector('[data-display-id="layer:0"]');
      const button = row.querySelector('[data-action="item-visibility"]'); button.focus();
      const before = creates, start = performance.now();
      for (let i = 0; i < 20; i++) panel.setVisibility(['layer:0'], i % 2 === 1);
      const elapsedMs = performance.now() - start;
      measurements.push({ name, round, toggles: 20, elapsedMs, createdElements: creates - before,
        retainedRow: row === document.querySelector('[data-display-id="layer:0"]'), retainedFocus: document.activeElement === button });
      if (name === 'Candidate') {
        window.panel = panel; window.rows = rows; window.applied = applied;
        panel.setVisibility(['layer:0'], false);
        const beforeRefresh = applied.length;
        panel.setContext(`measurement-${name}-${round}`, 'owner', rows.map(item => ({ ...item, visible: item.id === 'layer:0' ? false : true })));
        measurements.at(-1).duplicateApplyAfterDefaultSync = applied.length - beforeRefresh;
      }
      panel.dispose();
    }
    return measurements;
  });
  const candidate = results.filter(row => row.name === 'Candidate');
  for (const row of candidate) {
    assert.equal(row.createdElements, 0); assert.equal(row.retainedRow, true); assert.equal(row.retainedFocus, true);
    assert.equal(row.duplicateApplyAfterDefaultSync, 0, 'synchronizing a saved default must not apply the same visibility twice');
  }
  // An item can occur in multiple groups. Every existing row/count must update.
  await page.evaluate(() => {
    localStorage.setItem('scene-display:v1:["groups","owner"]', JSON.stringify({ version: 1, view: 'groups', groups: [
      { id: 'a', name: '甲组', members: ['layer:0', 'layer:1', 'missing'] },
      { id: 'b', name: '乙组', members: ['layer:0'] },
    ] }));
    window.applied = [];
    window.panel = new Candidate.SceneDisplayPanel(document.querySelector('#host'), { onApply: (...args) => applied.push(args) });
    panel.setContext('groups', 'owner', rows.slice(0, 2)); panel.setVisibility(['layer:0'], false);
  });
  assert.equal(await page.locator('[data-display-id="layer:0"].is-hidden').count(), 2);
  assert.equal(await page.locator('[data-display-id="layer:0"] [data-action="item-locate"]:disabled').count(), 2);
  assert.equal(await page.locator('[data-group-id="a"] .sdp-count').innerText(), '1/2 显示');
  assert.equal(await page.locator('[data-toggle-group="a"]').evaluate(node => node.indeterminate), true);
  await page.locator('[data-group-id="b"] [data-action="group-show"]').click();
  assert.equal(await page.locator('[data-display-id="layer:0"].is-hidden').count(), 0);
  assert.equal(await page.locator('[data-toggle-group="a"]').isChecked(), true);
  assert.deepEqual(await page.evaluate(() => applied.at(-1)[2]), { ids: ['layer:0'] });
  await page.locator('[data-role="labels-visible"]').uncheck();
  assert.deepEqual(await page.evaluate(() => applied.at(-1)[2]), { ids: [], labelsChanged: true });
  await page.evaluate(() => panel.reapply());
  assert.equal(await page.evaluate(() => applied.at(-1)[2]), undefined, 'explicit recovery always requests the full scene apply');
  await page.evaluate(() => panel.dispose());
  assert.deepEqual(errors, []);
  const median = name => results.filter(row => row.name === name).map(row => row.elapsedMs).sort((a, b) => a - b)[2];
  const report = { status: 'PASS', items: 1500, repeats: 5, togglesPerRepeat: 20, baselineMedianMs: median('Baseline'), candidateMedianMs: median('Candidate'), results, errors };
  const output = 'output/display-cad-startup-20261203';
  await mkdir(output, { recursive: true }); await writeFile(`${output}/cad-visibility-performance.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
