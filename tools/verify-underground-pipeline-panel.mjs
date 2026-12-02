// Isolated 2D form checks. No Cesium Viewer, project service or production data is opened.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

const output = resolve(process.argv[2] || 'output/underground-pipelines-20261202/panel');
await mkdir(output, { recursive: true });
const fixture = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pipeline panel fixture</title>
<style>html{background:#04101d;color-scheme:dark}body{margin:0;padding:20px;font-family:system-ui}#host{box-sizing:border-box;width:368px;max-width:100%;padding:18px;background:#071a2d;border:1px solid #285476}@media(max-width:500px){body{padding:8px}#host{width:100%;padding:14px}}</style><div id="host"></div>
<script type="module">
import {PipelinePanel,pipelineElevationPreview} from '/src/undergroundPipelines/panel.ts';
import {fitCadView,cadBounds,cadToScreen} from '/src/undergroundPipelines/cadSelection.ts';
const line=(id,y)=>({id,layer:y?'排水':'给水',sourceType:'LINE',closed:false,points:[{x:0,y},{x:100,y}]});
const features=[line('first',0),line('second',40),{id:'ring',layer:'给水',sourceType:'CIRCLE',closed:true,points:[{x:130,y:0},{x:180,y:0},{x:180,y:50},{x:130,y:50}]}, {...line('chain',0),sourceType:'LINE 组合'}, {...line('face',0),sourceType:'3DFACE'}];
const reference={modelId:'photo',modelName:'摄影 A',longitude:120,latitude:30,height:100,transform:[],pickedAt:'2026-12-02T00:00:00Z'};
const state={draft:{name:'',diameterMm:200,coverDepth:1.5,color:'#35c8ef'},targets:[{id:'photo',name:'摄影 A'}],plans:[],busy:false,canEdit:true,canSave:false,canCheck:false};
const calls=[];let panel;
const change=(type,value)=>{calls.push({type,value});};
const callbacks={onFile:file=>change('file',file.name),onFeature:feature=>{state.draft.source=feature?{fileName:'fixture.dxf',sha256:'fixture',parserVersion:1,feature}:undefined;change('feature',feature?.id);panel.render(state);},onDraftChange:part=>{Object.assign(state.draft,part);change('draft',part);panel.render(state);},onCoordinates:coordinates=>{state.draft.coordinates=coordinates;change('coordinates',coordinates);panel.render(state);},onPickReference:id=>{state.draft.reference={...reference,modelId:id};change('pick',id);panel.render(state);},onAlignReference:()=>change('align'),onPreview:()=>change('preview'),onSave:()=>change('save'),onCancel:()=>change('cancel'),onCheck:()=>change('check'),onEdit:id=>change('edit',id),onDelete:id=>change('delete',id),onLocate:id=>change('locate',id),onVisibility:(id,visible)=>change('visibility',{id,visible}),onLocateHit:index=>change('hit',index),onXray:enabled=>change('xray',enabled)};
panel=new PipelinePanel(document.querySelector('#host'),callbacks);panel.setDrawing({features,warnings:['这是合成图纸。']},'fixture.dxf');panel.render(state);
window.fixture={panel,state,calls,features,reference,render:()=>panel.render(state),height:pipelineElevationPreview,
 point:(x,y)=>{const canvas=document.querySelector('canvas'),r=canvas.getBoundingClientRect();const view=fitCadView(cadBounds(features.slice(0,3)),r.width,r.height),p=cadToScreen({x,y},view);return{x:r.left+p.x,y:r.top+p.y};}};
</script></html>`;
let server, browser;
const checks = [], errors = [];
const check = async (name, fn) => { await fn(); checks.push({ name, passed: true }); console.log(`PASS ${name}`); };
try {
  server = await createServer({ configFile: false, root: process.cwd(), cacheDir: '.vite/pipeline-panel-check', optimizeDeps: { noDiscovery: true, entries: [] },
    plugins: [{ name: 'pipeline-panel-fixture', configureServer(vite) {
      vite.middlewares.use((request, response, next) => { if (request.url?.split('?')[0] !== '/__pipeline-panel') return next(); response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(fixture); });
    } }], server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null } });
  await server.listen(); await server.watcher.close();
  const { chromium } = await import(pathToFileURL(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  page.on('pageerror', error => errors.push(String(error)));
  const address = server.httpServer.address();
  await page.goto(`http://127.0.0.1:${address.port}/__pipeline-panel`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.fixture);
  await check('drawing has no default selection and exposes only three authored line features', async () => {
    assert.equal(await page.locator('[data-upp=feature]').inputValue(), '');
    assert.equal(await page.locator('[data-upp=feature] option').count(), 4);
    assert.equal(await page.evaluate(() => window.fixture.calls.length), 0);
    assert.match(await page.locator('[data-upp=drawing-note]').innerText(), /排除 2/);
  });
  await check('canvas click selects exact authored line; dragging pans without selecting another', async () => {
    const point = await page.evaluate(() => window.fixture.point(50, 40));
    await page.mouse.click(point.x, point.y);
    assert.equal(await page.locator('[data-upp=feature]').inputValue(), 'second');
    const before = await page.evaluate(() => window.fixture.calls.filter(call => call.type === 'feature').length);
    await page.mouse.move(point.x, point.y); await page.mouse.down(); await page.mouse.move(point.x + 45, point.y + 20, { steps: 5 }); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.type === 'feature').length), before);
    await page.locator('[data-upp-action=fit]').click();
  });
  await check('layer filter and native keyboard selection remain available', async () => {
    await page.locator('[data-upp=layer]').selectOption('给水');
    assert.equal(await page.locator('[data-upp=feature] option').count(), 3);
    await page.locator('[data-upp=feature]').selectOption('ring');
    assert.match(await page.locator('[data-upp=feature-info]').innerText(), /闭合环线/);
    await page.locator('[data-upp=feature]').focus(); await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-upp=feature]').inputValue(), 'first');
  });
  await check('continuous render preserves the real input node, cursor and incomplete numeric edit', async () => {
    const name = page.locator('[data-upp=name]'); await name.fill('给水管线');
    await name.evaluate(input => { window.inputBefore = input; input.setSelectionRange(2, 2); });
    await page.evaluate(() => { for (let i = 0; i < 10; i++) window.fixture.render(); });
    assert.deepEqual(await name.evaluate(input => ({ same: input === window.inputBefore, active: document.activeElement === input, cursor: input.selectionStart })), { same: true, active: true, cursor: 2 });
    await page.locator('[data-upp=diameter]').fill('');
    await page.evaluate(() => window.fixture.render());
    assert.equal(await page.locator('[data-upp=diameter]').inputValue(), '');
    assert.equal(await page.evaluate(() => Number.isNaN(window.fixture.state.draft.diameterMm)), true);
    await page.locator('[data-upp=diameter-preset]').selectOption('400');
    assert.equal(await page.locator('[data-upp=diameter]').inputValue(), '400');
  });
  await check('reference point and diameter units produce crown and center heights without implicit alignment', async () => {
    await page.locator('[data-upp=target]').selectOption('photo'); await page.locator('[data-upp-action=pick]').click();
    assert.equal(await page.locator('[data-upp=height-reference]').innerText(), '100.000 m');
    assert.equal(await page.locator('[data-upp=height-crown]').innerText(), '98.500 m');
    assert.equal(await page.locator('[data-upp=height-center]').innerText(), '98.300 m');
    assert.equal(await page.locator('[data-upp-coordinate=longitude]').inputValue(), '');
    assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.type === 'align')), false);
    await page.locator('[data-upp-action=align]').click();
    assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.type === 'align').length), 1);
  });
  await check('all coordinate modes keep explicit units, axis order and projected controls', async () => {
    await page.locator('[data-upp-coordinate=mode]').selectOption('gaussKruger');
    await page.locator('[data-upp-coordinate=centralMeridian]').fill('120');
    assert.equal(await page.evaluate(() => window.fixture.state.draft.coordinates.zoneNumber), 0, 'unprefixed GK coordinates must not contain an invalid hidden NaN band number');
    await page.locator('[data-upp-coordinate=hasZonePrefix]').check();
    await page.locator('[data-upp-coordinate=zoneNumber]').fill('40');
    await page.locator('[data-upp-coordinate=unit]').selectOption('mm');
    assert.equal(await page.evaluate(() => window.fixture.state.draft.coordinates.hasZonePrefix), true);
    assert.equal(await page.evaluate(() => window.fixture.state.draft.coordinates.unit), 'mm');
    await page.locator('[data-upp-coordinate=mode]').selectOption('geographic');
    assert.equal(await page.locator('[data-upp=unit-wrap]').isVisible(), false);
    await page.locator('[data-upp-coordinate=axisOrder]').selectOption('northEast');
    assert.deepEqual(await page.evaluate(() => window.fixture.state.draft.coordinates), { mode: 'geographic', axisOrder: 'northEast' });
  });
  await check('atomic saving disables cancellation while cancellable computations keep it available', async () => {
    await page.evaluate(() => { const f = window.fixture; f.state.busy = true; f.state.cancelDisabled = true; f.render(); });
    assert.equal(await page.locator('[data-upp-action=cancel]').isEnabled(), false);
    assert.equal(await page.locator('[data-upp-action=preview]').isEnabled(), false);
    await page.evaluate(() => { const f = window.fixture; f.state.cancelDisabled = false; f.render(); });
    assert.equal(await page.locator('[data-upp-action=cancel]').isEnabled(), true);
    await page.locator('[data-upp-action=cancel]').click();
    assert.equal(await page.evaluate(() => window.fixture.calls.at(-1).type), 'cancel');
    await page.evaluate(() => { window.fixture.state.busy = false; window.fixture.render(); });
  });
  await check('read-only state blocks edits but preserves visibility, locate and collision results', async () => {
    await page.evaluate(() => { const f = window.fixture; f.state.canEdit = false; f.state.plans = [{ id: 'pipe-one', name: '<img src=x onerror=alert(1)>', diameterMm: 400, coverDepth: 1.5, revision: 1 }]; f.state.collision = { text: '发现 1 处碰撞；全部范围检查完成。', hits: [{ modelName: '工程梁体 A', detail: '定位相交处' }] }; f.render(); });
    assert.equal(await page.locator('[data-upp=name]').isEnabled(), false);
    assert.equal(await page.locator('[data-upp-action=edit]').isEnabled(), false);
    assert.equal(await page.locator('[data-upp-action=locate]').isEnabled(), true);
    assert.equal(await page.locator('.upp-plan img').count(), 0);
    await page.locator('[data-upp-visible]').uncheck(); await page.locator('[data-upp-action=locate]').click(); await page.locator('[data-upp-hit="0"]').click();
    assert.deepEqual(await page.evaluate(() => window.fixture.calls.slice(-3).map(call => call.type)), ['visibility', 'locate', 'hit']);
  });
  await check('narrow screens have reachable controls without horizontal overflow', async () => {
    for (const width of [1440, 1000, 760, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('[data-upp-action=locate]').scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${width}px page overflow`);
      assert.equal(await page.locator('[data-upp-action=locate]').isVisible(), true);
    }
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.evaluate(() => { window.fixture.state.canEdit = true; window.fixture.render(); window.scrollTo(0, 0); });
  await page.screenshot({ path: join(output, 'panel-390.png'), fullPage: true });
  await check('dispose detaches callbacks and removes the owned form', async () => {
    await page.evaluate(() => window.fixture.panel.dispose()); assert.equal(await page.locator('#host').innerHTML(), '');
  });
  assert.deepEqual(errors, []);
} catch (error) { checks.push({ name: 'failure', passed: false, error: String(error?.stack || error) }); console.error(error); process.exitCode = 1; }
finally { await browser?.close(); await server?.close(); await writeFile(join(output, 'report.json'), JSON.stringify({ passed: checks.filter(item => item.passed).length, failed: checks.filter(item => !item.passed).length, checks, pageErrors: errors }, null, 2)); }
