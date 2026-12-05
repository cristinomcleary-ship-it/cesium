/** Real main/startup with synthetic in-memory resource responses and a held metrics
 * request. Point only at an isolated candidate. No project files or records are written. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GlbWriter, IDENTITY } from './sketchup/glb-writer.mjs';

const base = (process.env.BASE_URL || 'http://127.0.0.1:5291').replace(/\/$/, '');
const origin = new URL(base).origin;
const traceCamera = process.env.STARTUP_BOUNDARIES_TRACE === '1';
const output = resolve(process.env.STARTUP_BOUNDARIES_OUT || 'output/display-cad-startup-20261203/startup-boundaries');
await mkdir(output, { recursive: true });
const report = { classification: 'isolated-real-main-startup-synthetic-resource-responses', startedAt: new Date().toISOString(),
  base, checks: [], pageErrors: [], businessWrites: [], limitations: ['Synthetic model and pipeline; no production data or performance timing claims.'] };
const writer = new GlbWriter();
writer.addFace({ positions: [0,0,0, 40,0,0, 0,40,0], normals: [0,0,1, 0,0,1, 0,0,1], indices: [0,1,2] }, IDENTITY,
  { key: 'startup-model', rgba: [.2,.7,.9,1] });
const model = Buffer.from(writer.finish('Synthetic startup model').bytes);
const stamp = '2026-12-03T00:00:00.000Z';
const record = { version: 1, id: 'startup-model', name: '合成启动模型', kind: 'Model', visible: true,
  createdAt: stamp, updatedAt: stamp, files: { data: { name: 'startup.glb', url: '/__startup_boundary__/model.glb' } },
  settings: { matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 6378137,0,20,1] } };
const savedView = { position: [6379137, 0, 0], direction: [-1, 0, 0], up: [0, 0, 1], basemap: 'local' };
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>启动边界合成验证</title><div id="app"></div><script type="module">
import { SceneLibrary } from '/src/sceneLibrary.ts';
import { buildPipelinePlan } from '/src/undergroundPipelines/definition.ts';
import { Camera } from '/node_modules/.vite/deps/cesium.js';
const probe = window.startupBoundary = { started:0, settled:false, error:null, trace:[] };
window.recordStartupBoundary = (event,camera,extra={}) => { if(!${traceCamera})return;const xyz=v=>[v.x,v.y,v.z];
 probe.trace.push({event,time:performance.now(),position:xyz(camera.positionWC),direction:xyz(camera.directionWC),up:xyz(camera.upWC),...extra}); };
if(${traceCamera}){
 const setView=Camera.prototype.setView;Camera.prototype.setView=function(options){recordStartupBoundary('setView:before',this,{stack:new Error().stack});
  const result=setView.apply(this,arguments);recordStartupBoundary('setView:after',this);return result;};
 const mark=SceneLibrary.prototype.markSceneInteraction;SceneLibrary.prototype.markSceneInteraction=function(){recordStartupBoundary('markSceneInteraction',this.hooks.viewer.camera,{allowed:this.startupViewAllowed,stack:new Error().stack});return mark.apply(this,arguments);};
}
window.startupBoundaryPlan = buildPipelinePlan({ name:'合成启动管线',diameterMm:300,coverDepth:1.5,color:'#35d7ff',
 source:{fileName:'startup.dxf',sha256:'a'.repeat(64),parserVersion:1,feature:{id:'line',layer:'PIPE',sourceType:'LINE',closed:false,points:[{x:0,y:0},{x:5,y:0}]}},
 coordinates:{mode:'local',referenceX:0,referenceY:0,longitude:120,latitude:30,rotation:0,unit:'m',axisOrder:'eastNorth'},
 reference:{modelId:'synthetic-photo',modelName:'合成摄影参考',longitude:120,latitude:30,height:20,transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],pickedAt:'${stamp}'},
},{id:'startup-pipeline',projectId:'safety:project',revision:1});
const start = SceneLibrary.prototype.start;
SceneLibrary.prototype.start = function(...args){probe.started++;probe.library=this;probe.viewer=this.hooks.viewer;recordStartupBoundary('start',probe.viewer.camera,{allowed:this.startupViewAllowed});
 const result=start.apply(this,args);void Promise.resolve(result).then(()=>{probe.settled=true;},error=>{probe.error=String(error);probe.settled=true;});return result;};
try{await import('/src/main.ts');}finally{SceneLibrary.prototype.start=start;}
</script></html>`;
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==', 'base64');
const playwright = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
let browser;
const persist = () => writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
async function check(name, run) {
  const check = { name, status: 'running' }; report.checks.push(check); await persist();
  try { check.evidence = await run(); check.status = 'passed'; console.log('PASS', name); }
  catch (error) { check.status = 'failed'; check.error = String(error.stack || error); throw error; }
  finally { await persist(); }
}
async function cameraSnapshot(page) {
  return page.evaluate(() => { const camera = startupBoundary.viewer.camera, xyz = value => [value.x, value.y, value.z];
    return { position: xyz(camera.positionWC), direction: xyz(camera.directionWC), up: xyz(camera.upWC) }; });
}
function sameCamera(actual, expected) {
  for (const key of ['position', 'direction', 'up']) for (let i = 0; i < 3; i++)
    assert(Math.abs(actual[key][i] - expected[key][i]) < 1e-6, `Camera ${key} changed: ${JSON.stringify({ actual, expected })}`);
}
async function scenario(denied, cameraBoundary = false) {
  const navigatesDuringRestore = cameraBoundary === 'queued' || cameraBoundary === 'cancelled';
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage(); page.setDefaultTimeout(30000);
  const state = { stateRequests: 0, metricsRequests: 0, pipelineRequests: 0, modelRequests: 0, metricsReleased: false, metricsFinished: false };
  let closing = false;
  let releaseMetrics; const metricsGate = new Promise(resolve => { releaseMetrics = resolve; });
  let releaseModel; const modelGate = new Promise(resolve => { releaseModel = resolve; });
  page.on('pageerror', error => report.pageErrors.push({ denied, error: String(error.stack || error) }));
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
    if (url.origin !== origin) return request.resourceType() === 'image' ? route.fulfill({ contentType: 'image/png', body: pixel }) : route.abort();
    if (path.startsWith('/__basemap/')) return route.fulfill({ contentType: 'image/png', body: pixel });
    if (traceCamera && path === '/src/sceneLibrary.ts') {
      const response = await route.fetch(), original = await response.text();
      const marker = 'constructor(hooks) {';
      assert.equal(original.split(marker).length, 2, 'Trace must instrument exactly the production library constructor');
      const body = original.replace(marker, marker + '\nwindow.recordStartupBoundary?.("constructor", hooks.viewer.camera);');
      return route.fulfill({ response, body });
    }
    if (path === '/__startup_boundary__/page') return route.fulfill({ contentType: 'text/html', body: html });
    if (path === '/__startup_boundary__/model.glb') {
      state.modelRequests++; if (cameraBoundary) await modelGate;
      if (!closing && !page.isClosed()) return route.fulfill({ contentType: 'model/gltf-binary', body: model });
      return;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && path.startsWith('/__')) {
      if (path === '/__library/view') return route.fulfill({ contentType: 'application/json', json: { ok: true } });
      report.businessWrites.push({ denied, path, method: request.method() }); return route.abort();
    }
    if (path === '/__library/records') return route.fulfill({ contentType: 'application/json', json: { records: [record], problems: [], ...(cameraBoundary ? { view: savedView } : {}) } });
    if (path === '/__management/state') {
      state.stateRequests++;
      if (denied) return route.fulfill({ status: 403, contentType: 'application/json', json: { error: 'Synthetic permission denied' } });
    }
    if (path === '/__management/metrics') {
      state.metricsRequests++; await metricsGate;
      if (closing || page.isClosed()) return;
      const response = await route.fetch(); await route.fulfill({ response }); state.metricsFinished = true; return;
    }
    if (path === '/__underground-pipelines') {
      state.pipelineRequests++;
      const plan = await page.evaluate(() => window.startupBoundaryPlan);
      return route.fulfill({ contentType: 'application/json', json: { version: 1, projectId: 'safety:project', plans: [plan] } });
    }
    return route.continue();
  });
  try {
    const modelRequest = cameraBoundary ? page.waitForRequest(request => new URL(request.url()).pathname === '/__startup_boundary__/model.glb') : undefined;
    await page.goto(base + '/__startup_boundary__/page?screen=display', { waitUntil: 'domcontentloaded', timeout: 60000 });
    let cameraEvidence;
    if (modelRequest) {
      await modelRequest;
      assert.equal(await page.evaluate(() => startupBoundary.settled), false, 'Model gate must still hold startup open');
      const beforeModelReady = await cameraSnapshot(page);
      assert.notDeepEqual(beforeModelReady.position, savedView.position, 'Saved view must wait for resource restoration');
      let takeover;
      if (navigatesDuringRestore) {
        await page.locator('[data-sp-view="machinery"]').click();
        await page.locator('[data-sp-view="overview"]').click();
        assert.equal(await page.locator('[data-sp-view][aria-pressed="true"]').count(), 0);
        if (cameraBoundary === 'cancelled') {
          await page.locator('[data-sp-action="workbench"]').click();
          await page.locator('#returnScenePresentation').click();
        }
      }
      if (cameraBoundary === 'takeover') {
        // Exercise a real Cesium camera move, without changing the library guard.
        await page.evaluate(() => { const viewer = startupBoundary.viewer, target = viewer.camera.positionWC.clone();
          target.y += 50; viewer.camera.setView({ destination: target }); viewer.scene.requestRender(); });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        takeover = await cameraSnapshot(page); assert.notDeepEqual(takeover.position, beforeModelReady.position);
      }
      releaseModel();
      cameraEvidence = { beforeModelReady, ...(takeover ? { takeover } : {}), savedViewDeferredUntilModelReady: true };
    }
    await page.waitForFunction(() => window.startupBoundary?.settled, undefined, { timeout: 60000 });
    if (cameraBoundary === 'queued') {
      await page.waitForFunction(() => document.querySelector('[data-sp-view="overview"]')?.getAttribute('aria-pressed') === 'true');
      await page.locator('[data-sp-action="workbench"]').click();
      await page.locator('#returnScenePresentation').click();
    }
    if (cameraEvidence) {
      const afterRestore = await cameraSnapshot(page); sameCamera(afterRestore, cameraEvidence.takeover ?? savedView);
      cameraEvidence.afterRestore = afterRestore;
    }
    assert(await page.locator('.scene-presentation').isVisible(), 'Display deep link must remain usable during startup');
    if (navigatesDuringRestore) {
      // A deliberate workbench revisit may refresh permissions. The uninterrupted
      // startup scenarios below separately verify the single initial request.
      assert.equal(await page.locator('[data-sp-view][aria-pressed="true"]').count(), 0);
      assert.equal(state.modelRequests, 1);
      return { cameraEvidence, modelRequests: state.modelRequests, finalView: 'original' };
    }
    const runtime = await page.evaluate(async () => {
      const p = startupBoundary, w = window.__managementWorkspace; await w.ready;
      const resources = w.safety.options.getImports();
      return { started: p.started, settled: p.settled, error: p.error, libraryError: p.library.loadError,
        libraryBusy: p.library.busy, projectId: w.getWorkbenchMachineryState().projectId, canView: w.getWorkbenchMachineryState().canView,
        access: w.getWorkbenchLayerAccess(), importedIds: resources.map(item => item.id),
        modelReady: resources.find(item => item.id === 'startup-model')?.resource.ready ?? false,
        sameViewer: w.viewer === p.viewer };
    });
    assert.equal(runtime.started, 1); assert.equal(runtime.settled, true); assert.equal(runtime.error, null); assert.equal(runtime.libraryBusy, false); assert.equal(runtime.sameViewer, true);
    assert.equal(state.stateRequests, 1, 'Startup must reuse the constructor state request instead of refreshing it again');
    if (denied) {
      assert.equal(runtime.canView, false); assert.deepEqual(runtime.access, { models: false, files: false, media: false });
      assert.deepEqual(runtime.importedIds, []); assert.equal(state.modelRequests, 0); assert.equal(state.pipelineRequests, 0); assert.equal(state.metricsRequests, 0);
    } else {
      await page.waitForFunction(() => document.querySelector('[data-sp-object="pipeline:startup-pipeline"]')?.disabled === false);
      assert.equal(runtime.projectId, 'safety:project'); assert.equal(runtime.canView, true); assert.equal(runtime.modelReady, true); assert(runtime.importedIds.includes('startup-model'));
      assert.equal(state.metricsRequests, 1); assert.equal(state.pipelineRequests, 1); assert.equal(state.modelRequests, 1); assert.equal(state.metricsFinished, false);
      const pipeVisible = await page.evaluate(() => {
        const primitives = startupBoundary.viewer.scene.primitives;
        for (let i = 0; i < primitives.length; i++) { const p = primitives.get(i), ids = p._instanceIds ?? [p.geometryInstances?.id];
          if (ids.some(id => id?.undergroundPipelineId === 'startup-pipeline')) return p.show;
        }
        return false;
      });
      assert.equal(pipeVisible, true, 'Saved pipeline must be attached while metrics are still pending');
      if (!cameraBoundary) {
        const original = await cameraSnapshot(page);
        for (const [view, model, pipeline] of [['pipelines', true, true], ['machinery', false, false], ['overview', true, false]]) {
          await page.locator(`[data-sp-view="${view}"]`).click();
          await page.waitForFunction(({view, model, pipeline}) => {
            const layer = window.__managementWorkspace.safety.options.getImports().find(item => item.id === 'startup-model');
            const pipe = document.querySelector('[data-sp-object="pipeline:startup-pipeline"]');
            return document.querySelector(`[data-sp-view="${view}"]`)?.getAttribute('aria-pressed') === 'true'
              && layer?.resource.show === model && pipe && !pipe.disabled === pipeline;
          }, {view, model, pipeline});
        }
        await page.locator('[data-sp-action="workbench"]').click();
        sameCamera(await cameraSnapshot(page), original);
        await page.locator('#returnScenePresentation').click();
        await page.waitForFunction(() => document.querySelector('[data-sp-object="pipeline:startup-pipeline"]')?.disabled === false);
        assert.equal(await page.locator('[data-sp-view][aria-pressed="true"]').count(), 0);
      }
    }
    const beforeRelease = { ...state };
    await page.screenshot({ path: join(output, denied ? 'permission-denied.png' : cameraBoundary === 'takeover' ? 'camera-retained-after-model-ready.png'
      : cameraBoundary ? 'saved-camera-after-model-ready.png' : 'metrics-pending-scene-ready.png') });
    state.metricsReleased = true; releaseMetrics();
    if (!denied) { await page.waitForResponse(response => new URL(response.url()).pathname === '/__management/metrics'); }
    return { runtime, beforeRelease, pipelineRestoredBeforeMetrics: !denied, ...(cameraEvidence ? { cameraEvidence } : {}),
      ...(traceCamera ? { cameraTrace: await page.evaluate(() => startupBoundary.trace) } : {}) };
  } catch (error) {
    report.failureState = { denied, ...state, runtime: await page.evaluate(() => ({
      started: window.startupBoundary?.started, settled: window.startupBoundary?.settled,
      projectId: window.__managementWorkspace?.getWorkbenchMachineryState().projectId,
      access: window.__managementWorkspace?.getWorkbenchLayerAccess(),
      cameraTrace: window.startupBoundary?.trace,
    })).catch(() => null) };
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {}); throw error;
  } finally { closing = true; releaseModel(); releaseMetrics(); await context.close(); }
}
try {
  browser = await playwright.chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  await check('held metrics cannot block project permissions, model restore or saved pipeline display', () => scenario(false));
  await check('denied project permissions settle startup without model or pipeline reads', () => scenario(true));
  await check('saved view restores after the held model finishes when the camera is untouched', () => scenario(false, 'saved'));
  await check('camera takeover during a held model restore is preserved after completion', () => scenario(false, 'takeover'));
  await check('only the latest requested display view applies after model restore and exit recovers the saved camera', () => scenario(false, 'queued'));
  await check('leaving display during startup discards pending view changes', () => scenario(false, 'cancelled'));
  await check('startup introduces no uncaught errors or business mutations', async () => { assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.businessWrites, []); });
  report.result = 'passed';
} catch (error) { report.result = 'failed'; report.error = String(error.stack || error); process.exitCode = 1; }
finally { await browser?.close(); report.finishedAt = new Date().toISOString(); await persist(); console.log(JSON.stringify({ result: report.result, checks: report.checks.length, output })); }
