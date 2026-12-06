/** Real main-page/WebGL acceptance using fresh synthetic data only.
 * CAD import, reference picking, previews, collision Worker and mutations all use
 * the visible UI. Existing viewer diagnostics are read solely for camera framing
 * and verification; no controller/debug setters are added to production code.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { Cartesian3, Matrix4, Transforms } from 'cesium';
import { createServer } from 'vite';
import { GlbWriter, IDENTITY } from './sketchup/glb-writer.mjs';

const output = resolve(process.env.PIPELINE_VERIFY_OUT || 'output/underground-pipelines-20261202/integration');
await mkdir(output, { recursive: true });
const runDirectory = await mkdtemp(join(output, 'run-'));
const dataDir = join(runDirectory, 'isolated-data'); await mkdir(dataDir);
for (const key of ['CESIUM_DATA_DIR', 'CESIUM_MANAGEMENT_DATA_DIR', 'CESIUM_SAFETY_DATA_DIR']) process.env[key] = dataDir;
const report = { startedAt: new Date().toISOString(), classification: 'real-main-native-pipeline-model-range-ui-hardware-webgl-isolated-synthetic-data', collisionMode: 'model-range',
  dataDir, runDirectory, productionDataReadOrModified: false, checks: [], screenshots: [], pageErrors: [], consoleErrors: [],
  renderErrors: [], workerUrls: [], externalRequestsBlocked: [], fixtureRequests: [], passed: false };
const site = { longitude: 121, latitude: 31, height: 20 }, prefix = '/__pipeline_fixture__/';
const photoPath = prefix + 'pipeline-photography.json', modelName = 'Pipeline-engineering-solid.glb';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function face(writer, points, normal, color) {
  writer.addFace({ positions: points.flatMap(point => point.map(value => value / .0254)), normals: points.flatMap(() => normal), indices: [0, 1, 2, 0, 2, 3] }, IDENTITY, { key: color.join(','), rgba: color });
}
function fixtures() {
  const photo = new GlbWriter();
  face(photo, [[-100,-100,0],[100,-100,0],[100,100,0],[-100,100,0]], [0,0,1], [.12,.48,.55,1]);
  const photograph = Buffer.from(photo.finish('Synthetic pipeline photography plane').bytes);
  const tiles = Buffer.from(JSON.stringify({ asset: { version: '1.1' }, geometricError: 25, root: {
    transform: Matrix4.toArray(Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(site.longitude, site.latitude, site.height))),
    boundingVolume: { box: [0,0,0,100,0,0,0,100,0,0,0,1] }, geometricError: 0, refine: 'REPLACE', content: { uri: 'photography.glb' },
  } }));
  const writer = new GlbWriter(), vertices = [[-3,-3,0],[3,-3,0],[3,3,0],[-3,3,0],[-3,-3,6],[3,-3,6],[3,3,6],[-3,3,6]];
  for (const [indices, normal] of [[[0,3,2,1],[0,0,-1]],[[4,5,6,7],[0,0,1]],[[0,1,5,4],[0,-1,0]],[[1,2,6,5],[1,0,0]],[[2,3,7,6],[0,1,0]],[[3,0,4,7],[-1,0,0]]])
    face(writer, indices.map(index => vertices[index]), normal, [.7,.58,.32,1]);
  return { source: new Map([[photoPath, { bytes: tiles, mime: 'application/json' }], [prefix + 'photography.glb', { bytes: photograph, mime: 'model/gltf-binary' }]]), model: Buffer.from(writer.finish('Synthetic closed engineering cube').bytes) };
}
const generated = fixtures();
const dxf = Buffer.from(['0','SECTION','2','ENTITIES', ...[0,10].flatMap((y,index) => ['0','LINE','8',`管线${index+1}`,'10','0','20',String(y),'30','0','11','60','21',String(y),'31','0']), '0','ENDSEC','0','EOF',''].join('\n'));
const cadimport = Buffer.from(JSON.stringify({ format: 'cesium-cad-import', version: 2, source: { name: 'Synthetic-pipeline-ring.dwg', format: 'DWG', generatedAt: new Date().toISOString() },
  statistics: { sourceEntities: 2, displayEntities: 2, skippedEntities: 0, unknownEntities: 0, layers: ['闭合管线', '面图元'] }, warnings: [],
  entities: [{ type: 'POLYLINE', sourceType: 'LWPOLYLINE', layer: '闭合管线', closed: true, vertices: [{x:0,y:0},{x:10,y:0},{x:10,y:10},{x:0,y:10}] },
    { type: '3DFACE', sourceType: '3DFACE', layer: '面图元', closed: true, vertices: [{x:30,y:30},{x:40,y:30},{x:40,y:40}] }] }));
report.fixtures = { site, sourceHashes: Object.fromEntries([...generated.source].map(([path,file]) => [path,hash(file.bytes)])), modelHash: hash(generated.model), dxfHash: hash(dxf), cadimportHash: hash(cadimport),
  modelLocation: { longitude: 121, latitude: 31, height: 16 }, modelSizeMeters: [6,6,6], limitations: ['Synthetic geometry, not surveyed field accuracy evidence', 'Pipe uses one picked reference level; terrain is not a collision target', 'Collision means suspected overlap with conservative model ranges; it does not prove precise triangle or material contact'] };
let server, browser, context, page, origin, photoId, modelId, planId, checkInProgress;
const panel = () => page.locator('[data-panel="underground-pipelines"]');
const field = key => panel().locator(`[data-upp="${key}"]`);
const action = key => panel().locator(`[data-upp-action="${key}"]`);
async function persistReport() { await writeFile(join(output,'report.json'), JSON.stringify(report,null,2)); await writeFile(join(runDirectory,'report.json'),JSON.stringify(report,null,2)); }
async function check(name, run) {
  console.log('RUN',name); checkInProgress = { name, status: 'running' }; report.checks.push(checkInProgress); await persistReport();
  checkInProgress.evidence = await run(); checkInProgress.status = 'passed'; console.log('PASS',name); await persistReport();
}
async function screenshot(name) { const path = join(runDirectory, `${name}.png`); await page.screenshot({ path, timeout: 30000 }); report.screenshots.push(path); return path; }
async function ready() {
  await page.waitForFunction(() => window.__managementWorkspace?.ui?.getSnapshot()?.projectId, undefined, { timeout: 60000 });
  await page.evaluate(() => { window.__pipelineRenderErrors = []; window.__managementWorkspace.viewer.scene.renderError.addEventListener((_scene,error) => window.__pipelineRenderErrors.push(String(error.stack || error))); });
  if (await page.locator('body.scene-presentation-open').count()) await page.locator('[data-sp-action="workbench"]').click();
}
async function frames(count = 3) { await page.evaluate(async count => { const { renderFixtureFrames } = await import('/tools/fixtures/render-fixture-frames.ts'); await renderFixtureFrames(window.__managementWorkspace.viewer.scene,count,() => window.__pipelineRenderErrors); }, count); }
async function expand(selector) {
  const details = page.locator('details').filter({has:page.locator(selector)});
  for (let i=0;i<await details.count();i++) if (await details.nth(i).getAttribute('open') === null) await details.nth(i).locator(':scope > summary').click();
}
async function openTab(tab) {
  const nav=page.locator('.function-centers'); if (!(await nav.isVisible())) await page.locator('.function-centers-toggle').click();
  const button=page.locator(`.tab[data-tab="${tab}"]`), group=page.locator('details.function-center').filter({has:button});
  if (await group.count() && await group.getAttribute('open') === null) await group.locator(':scope > summary').click();
  await button.click();
}
async function records() { const response=await context.request.get(origin+'/__library/records'); assert.equal(response.status(),200,await response.text()); return (await response.json()).records; }
async function plans() { const response=await context.request.get(origin+'/__underground-pipelines?projectId=safety%3Aproject',{headers:{'X-Cesium-Library':'1'}}); assert.equal(response.status(),200,await response.text()); return (await response.json()).plans; }
async function modelReady() {
  await page.waitForFunction(id => { const scene=window.__managementWorkspace?.viewer?.scene; if(!scene)return false; for(let i=0;i<scene.primitives.length;i++){const p=scene.primitives.get(i);if(p.id?.engineeringModelId===id&&p.ready)return true;}return false; },modelId,{timeout:60000});
}
async function framePhotography() {
  await page.evaluate(async site => { const C=await import('/tools/fixtures/pipeline-cesium.ts'),v=window.__managementWorkspace.viewer;
    v.camera.cancelFlight();v.camera.lookAt(C.Cartesian3.fromDegrees(site.longitude,site.latitude,site.height),new C.HeadingPitchRange(0,-Math.PI/2,180));v.camera.lookAtTransform(C.Matrix4.IDENTITY);v.scene.requestRender(); },site);
  await page.waitForFunction(id=>{const w=window.__managementWorkspace;const item=w.safety.options.getImports().find(item=>item.id===id);if(!item)return false;w.viewer.scene.requestRender();return item.resource.tilesLoaded&&item.resource.root.contentReady;},photoId,{timeout:60000});await frames();
}
async function pickReference(east,north) {
  await framePhotography(); await field('target').selectOption(photoId); await action('pick').click();
  const screen=await page.evaluate(async ({site,east,north})=>{const C=await import('/tools/fixtures/pipeline-cesium.ts'),v=window.__managementWorkspace.viewer;
    const matrix=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(site.longitude,site.latitude,site.height));
    const world=C.Matrix4.multiplyByPoint(matrix,new C.Cartesian3(east,north,0),new C.Cartesian3());const point=C.SceneTransforms.worldToWindowCoordinates(v.scene,world),rect=v.canvas.getBoundingClientRect();
    return {x:rect.left+point.x,y:rect.top+point.y,inside:point.x>=0&&point.x<rect.width&&point.y>=0&&point.y<rect.height};}, {site,east,north});
  assert.equal(screen.inside,true,'Reference click must fall on the actual visible Cesium canvas'); await page.mouse.click(screen.x,screen.y);
  await page.waitForFunction(()=>document.querySelector('[data-upp="height-reference"]')?.textContent?.includes(' m'),undefined,{timeout:15000});
  assert.equal(await field('status').evaluate(el=>el.classList.contains('is-error')),false,await field('status').innerText());
  const height=Number((await field('height-reference').innerText()).replace(' m',''));assert.ok(Math.abs(height-site.height)<.05,`Actual photography height ${height}`);
  return {screen,height};
}
async function idle() { await page.waitForFunction(()=>document.querySelector('[data-panel="underground-pipelines"]')?.getAttribute('data-busy')==='false',undefined,{timeout:90000}); }
async function preview(expectCollision = false) { await action('preview').click();await idle();
  if(expectCollision)assert.match(await field('status').innerText(),/疑似碰撞.*工程模型范围重叠/);
  else assert.equal(await field('status').evaluate(el=>el.classList.contains('is-error')),false,await field('status').innerText());
  assert.equal(await action('save').isEnabled(),true,await field('status').innerText());await frames(); }
async function collide(expected) { await action('check').click();await idle();const text=await field('collision').innerText();assert.match(text,expected);assert.doesNotMatch(text,/未完成|不能判断/);return text; }
async function dialogAction(run, accept) { const prompt=page.waitForEvent('dialog'); const running=run(); const dialog=await prompt;const message=dialog.message();await(accept?dialog.accept():dialog.dismiss());await running;return message; }
async function saveWithCollision() {
  const responsePromise=page.waitForResponse(response=>response.url().endsWith('/__underground-pipelines')&&response.request().method()==='POST');
  const confirm=await dialogAction(()=>action('save').click(),true);assert.match(confirm,/模型范围重叠.*疑似碰撞/);const response=await responsePromise;assert.equal(response.status(),200,await response.text());await idle();
  const saved=(await response.json()).plan;assert.ok(saved.id);return saved;
}
async function openDirectoryRow() {
  await page.locator('[data-dock="display"]').click();const row=page.locator(`.sdp-item[data-display-id="pipeline:${planId}"]`);
  const group=page.locator('.sdp-category').filter({has:row});if(await group.count()&&await group.getAttribute('open')===null)await group.locator(':scope > summary').click();await row.waitFor({state:'visible'});return row;
}
async function pipelineRuntime(id) {
  return page.evaluate(id=>{const v=window.__managementWorkspace.viewer,result=[];
    for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);const ids=p._instanceIds??[p.geometryInstances?.id];if(ids.some(key=>key?.undergroundPipelineId===id))result.push({show:p.show,ready:p.ready,depth:p.appearance?.renderState?.depthTest?.enabled});}
    return {objects:result,renderErrors:window.__pipelineRenderErrors,cameraInputs:v.scene.screenSpaceCameraController.enableInputs};},id);
}

// Compare actual framebuffer pixels with the same camera and geometry. Only the
// synthetic cube is temporarily moved, to test both depth orders at one pixel.
async function measurePipeOcclusion(plan) {
  return page.evaluate(async ({plan,modelId}) => {
    const C=await import('/tools/fixtures/pipeline-cesium.ts');
    const viewer=window.__managementWorkspace.viewer, scene=viewer.scene;
    const primitives=Array.from({length:scene.primitives.length},(_,i)=>scene.primitives.get(i));
    const cube=primitives.find(item=>item.id?.engineeringModelId===modelId);
    const pipe=primitives.find(item=>(item._instanceIds??[item.geometryInstances?.id]).some(id=>id?.undergroundPipelineId===plan.id));
    const positions=plan.path.map(p=>C.Cartesian3.fromDegrees(p.longitude,p.latitude,p.height));
    const center=C.Cartesian3.lerp(positions[0],positions.at(-1),.5,new C.Cartesian3());
    const side=C.Cartesian3.lerp(positions[0],positions.at(-1),.7,new C.Cartesian3());
    viewer.camera.cancelFlight();
    viewer.camera.lookAt(center,new C.HeadingPitchRange(0,-Math.PI/2,48));
    viewer.camera.lookAtTransform(C.Matrix4.IDENTITY);
    const {renderFixtureFrames}=await import('/tools/fixtures/render-fixture-frames.ts');
    await renderFixtureFrames(scene,3);
    const read = async () => {
      let sample;
      const release=scene.postRender.addEventListener(()=>{
        sample=[center,side].map(world=>{
          const windowPoint=C.SceneTransforms.worldToWindowCoordinates(scene,world);
          const x=Math.round(windowPoint.x*scene.drawingBufferWidth/viewer.canvas.clientWidth);
          const y=scene.drawingBufferHeight-1-Math.round(windowPoint.y*scene.drawingBufferHeight/viewer.canvas.clientHeight);
          return [...scene.context.readPixels({x,y,width:1,height:1})].slice(0,3);
        });
      });
      try { await renderFixtureFrames(scene,2); return sample; } finally { release(); }
    };
    const savedMatrix=C.Matrix4.clone(cube.modelMatrix), savedShow=pipe.show;
    try {
      const throughCube=await read();
      pipe.show=false;
      const backRemoved=await read();
      const normal=C.Ellipsoid.WGS84.geodeticSurfaceNormal(center,new C.Cartesian3());
      const offset=C.Matrix4.fromTranslation(C.Cartesian3.multiplyByScalar(normal,-10,new C.Cartesian3()));
      cube.modelMatrix=C.Matrix4.multiply(offset,savedMatrix,new C.Matrix4());
      const loweredCube=await read();
      pipe.show=true;
      const front=await read();
      return {throughCube,backRemoved,loweredCube,front};
    } finally { cube.modelMatrix=savedMatrix; pipe.show=savedShow; scene.requestRender(); }
  },{plan,modelId});
}

try {
  server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},plugins:[{name:'synthetic-pipeline-sources',configureServer(vite){vite.middlewares.use((request,response,next)=>{
    const path=(request.url??'/').split('?')[0];if(!path.startsWith(prefix))return next();report.fixtureRequests.push(path);const file=generated.source.get(path);
    if(!file){response.statusCode=404;response.end();return;}response.setHeader('Content-Type',file.mime);response.setHeader('Content-Length',file.bytes.length);response.setHeader('Cache-Control','no-store');response.end(request.method==='HEAD'?undefined:file.bytes);
  });}}]});await server.listen();await server.watcher.close();origin=`http://127.0.0.1:${server.httpServer.address().port}`;report.origin=origin;
  const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE||join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
  browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--use-gl=angle','--use-angle=d3d11']});
  context=await browser.newContext({viewport:{width:1600,height:1000}});page=await context.newPage();page.setDefaultTimeout(30000);page.setDefaultNavigationTimeout(60000);
  await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.pathname.startsWith('/__basemap/'))return route.fulfill({contentType:'image/png',body:pixel});
    if(!['http:','https:'].includes(url.protocol)||url.origin===origin)return route.continue();report.externalRequestsBlocked.push(url.href);return route.request().resourceType()==='image'?route.fulfill({contentType:'image/png',body:pixel}):route.abort();});
  page.on('pageerror',error=>report.pageErrors.push(String(error.stack||error)));page.on('console',message=>{if(message.type()==='error')report.consoleErrors.push({text:message.text(),location:message.location()});});
  page.on('worker',worker=>report.workerUrls.push(worker.url()));
  await page.goto(origin,{waitUntil:'domcontentloaded'});await ready();
  report.gpu=await page.evaluate(()=>{const gl=window.__managementWorkspace.viewer.scene.context._gl,ext=gl.getExtension('WEBGL_debug_renderer_info');return {webgl2:gl instanceof WebGL2RenderingContext,renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)};});
  assert.equal(report.gpu.webgl2,true);assert.match(report.gpu.renderer,/NVIDIA.*RTX 4080/i,'This hardware acceptance requires the requested NVIDIA RTX 4080 renderer');report.browserVersion=browser.version();
  await check('native-photography-and-engineering-solid-import',async()=>{
    await openTab('tiles');await expand('#tilesUrl');await page.locator('#tilesUrl').fill(origin+photoPath);await page.locator('#loadTiles').click();
    await page.waitForFunction(()=>document.querySelector('#loadTiles')?.disabled===false&&document.querySelector('#tilesQualityStatus')?.textContent?.includes('pipeline-photography.json'),undefined,{timeout:60000});
    photoId=(await records()).find(record=>record.kind==='3D Tiles'&&record.settings.url?.includes(prefix))?.id;assert.ok(photoId);await framePhotography();
    await openTab('models');await page.locator('#modelFile').setInputFiles({name:modelName,mimeType:'model/gltf-binary',buffer:generated.model});await expand('#modelPlacement');await page.locator('#modelPlacement').selectOption('customGeo');
    for(const [key,value]of Object.entries({modelLon:121,modelLat:31,modelHeight:16,modelHeading:0,modelScale:1}))await page.locator('#'+key).fill(String(value));
    await page.locator('#loadModel').click();await page.waitForFunction(()=>document.querySelector('#modelLoadStatus')?.textContent?.includes('已放置并保存'),undefined,{timeout:60000});
    modelId=(await records()).find(record=>record.name===modelName)?.id;assert.ok(modelId);await modelReady();await framePhotography();
    assert.equal((await plans()).length,0);return {photoId,modelId,photographyActuallyRequested:report.fixtureRequests.includes(prefix+'photography.glb')};
  });
  await check('native-dxf-import-and-real-2d-line-click',async()=>{
    await openTab('underground-pipelines');await panel().waitFor({state:'visible'});await field('file').setInputFiles({name:'Pipeline-route.dxf',mimeType:'application/dxf',buffer:dxf});await idle();
    assert.equal(await field('feature').inputValue(),'');assert.equal(await field('feature').locator('option').count(),3);
    const point=await field('canvas').evaluate(async canvas=>{const {fitCadView,cadToScreen}=await import('/src/undergroundPipelines/cadSelection.ts');const r=canvas.getBoundingClientRect(),v=fitCadView({minX:0,minY:0,maxX:60,maxY:10},r.width,r.height),p=cadToScreen({x:20,y:0},v);return{x:r.left+p.x,y:r.top+p.y};});
    await page.mouse.click(point.x,point.y);assert.notEqual(await field('feature').inputValue(),'');assert.match(await field('feature-info').innerText(),/管线1/);
    await field('name').fill('管线验收 · 碰撞线路');await field('diameter').fill('1000');await field('cover').fill('1');await field('color-text').fill('#ffad42');
    return {feature:await field('feature').inputValue(),info:await field('feature-info').innerText(),defaultSelectionWasEmpty:true};
  });
  await check('photography-only-reference-and-complete-model-range-clear-worker-result',async()=>{
    const pick=await pickReference(-30,20);assert.equal(await panel().locator('[data-upp-coordinate="longitude"]').inputValue(),'');
    await action('align').click();await preview();const result=await collide(/1 个工程模型范围未与管体重叠/);
    assert.ok(report.workerUrls.some(url=>url.includes('collision.worker')),'A real collision worker must be created');await screenshot('01-clear-pipeline');
    return {pick,result,centerHeight:await field('height-center').innerText(),workerCreated:true};
  });
  await check('model-range-overlap-warning-and-crown-depth-save',async()=>{
    const pick=await pickReference(-30,0);await action('align').click();await preview(true);const result=await collide(/发现 \d+ 处疑似碰撞（模型范围重叠）/);
    assert.match(await field('hits').innerText(),/Pipeline-engineering-solid/);assert.match(await field('hits').innerText(),/疑似碰撞.*模型范围重叠/);
    await field('hits').locator('button').first().click();await frames();await framePhotography();await screenshot('02-model-range-overlap');
    const saved=await saveWithCollision();planId=saved.id;assert.equal(saved.diameterMm,1000);assert.equal(saved.coverDepth,1);assert.equal(saved.color,'#ffad42');assert.equal(saved.source.sha256,hash(dxf));
    assert.equal(saved.source.feature.points.length,2);assert.ok(saved.path.length>=2);for(const point of saved.path)assert.ok(Math.abs(point.height-(saved.reference.height-1-.5))<1e-8);
    assert.equal((await plans()).length,1);return {pick,result,id:planId,referenceHeight:saved.reference.height,centerHeight:saved.path[0].height,sourceHash:saved.source.sha256};
  });
  await check('cancelled-navigation-retains-draft-and-saved-record',async()=>{
    assert.equal(await field('xray').isChecked(),false);
    await field('xray').check();await frames();
    assert.equal((await pipelineRuntime(planId)).objects[0].depth,false);
    await field('xray').uncheck();await frames();
    assert.equal((await pipelineRuntime(planId)).objects[0].depth,true);
    await field('name').fill('尚未保存的修改');const prompt=await dialogAction(()=>openTab('models'),false);assert.match(prompt,/未保存/);assert.equal(await panel().isVisible(),true);assert.equal(await field('name').inputValue(),'尚未保存的修改');
    assert.equal((await plans())[0].name,'管线验收 · 碰撞线路');await page.locator('[data-dock="display"]').click();await page.locator('[data-dock="editor"]').click();assert.equal(await field('name').inputValue(),'尚未保存的修改');
    await dialogAction(()=>action('cancel').click(),true);return {prompt,draftRetained:true,directoryRoundtripRetained:true,savedRecordUnchanged:true};
  });
  await check('refresh-restores-pipeline-and-directory-visibility',async()=>{
    await page.reload({waitUntil:'domcontentloaded'});await ready();await modelReady();await framePhotography();assert.equal((await plans())[0].id,planId);
    const row=await openDirectoryRow();await frames();let runtime=await pipelineRuntime(planId);assert.equal(runtime.objects.length,1);assert.equal(runtime.objects[0].show,true);
    await row.locator('[data-action="item-visibility"]').click();await frames();assert.equal((await pipelineRuntime(planId)).objects[0].show,false);
    await row.locator('[data-action="item-visibility"]').click();await frames();assert.equal((await pipelineRuntime(planId)).objects[0].show,true);
    await screenshot('03-restored-directory');return {recordRestored:true,visibilityObservedOnActualPrimitive:true};
  });
  await check('direct-presentation-entry-restores-and-locates-saved-pipeline',async()=>{
    await page.goto(origin+'/?screen=display',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.__managementWorkspace?.ui?.getSnapshot()?.projectId,undefined,{timeout:60000});
    await page.evaluate(()=>{window.__pipelineRenderErrors=[];window.__managementWorkspace.viewer.scene.renderError.addEventListener((_scene,error)=>window.__pipelineRenderErrors.push(String(error.stack||error)));});
    await page.locator('body.scene-presentation-open').waitFor({state:'attached'});
    const entry=page.locator('[data-sp-category="地下管线"]');await page.waitForFunction(()=>document.querySelector('[data-sp-category="地下管线"] strong')?.textContent==='1',undefined,{timeout:60000});
    await entry.click();const object=page.locator(`[data-sp-object="pipeline:${planId}"]`);await object.waitFor({state:'visible'});
    await page.waitForFunction(id=>!document.querySelector(`[data-sp-object="pipeline:${id}"]`)?.disabled,planId,{timeout:60000});
    await frames();const before=await pipelineRuntime(planId);assert.equal(before.objects.length,1);assert.equal(before.objects[0].show,true);assert.equal(before.objects[0].depth,true);
    await object.click();await frames();assert.equal(await page.locator('body.scene-presentation-open').count(),1);assert.equal((await plans())[0].id,planId);
    await screenshot('03-direct-presentation-pipeline');await page.locator('[data-sp-action="workbench"]').click();
    return{restoredWithoutOpeningEditor:true,pipelineOverview:1,actualPrimitiveVisible:true,pipeDepthTest:true,locatedFromPresentation:true};
  });
  await check('presentation-views-control-native-layers-and-preserve-pipeline-record',async()=>{
    const originalPlan = (await plans())[0];
    await page.locator('#returnScenePresentation').click();
    const evidence = [];
    for (const [view, photography, structure, pipeline] of [
      ['pipelines', false, true, true], ['machinery', true, false, false], ['overview', true, true, false],
    ]) {
      const button = page.locator(`[data-sp-view="${view}"]`);
      await button.click();
      await page.waitForFunction(view => document.querySelector(`[data-sp-view="${view}"]`)?.getAttribute('aria-pressed') === 'true', view);
      const layers = await page.evaluate(({photoId,modelId}) => {
        const items = window.__managementWorkspace.safety.options.getImports();
        return [photoId,modelId].map(id => items.find(item => item.id === id)?.resource.show);
      }, {photoId,modelId});
      assert.deepEqual(layers,[photography,structure]);
      const runtime = await pipelineRuntime(planId);
      assert.equal(runtime.objects.length,1);
      assert.equal(runtime.objects[0].show,pipeline);
      evidence.push({view,photography,structure,pipeline});
      if (view==='pipelines') {
        assert.equal(runtime.objects[0].depth,true);
        const pixels=await measurePipeOcclusion(originalPlan);
        const gap=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])));
        assert.ok(gap(pixels.throughCube[0],pixels.backRemoved[0])<=3,'Structure must occlude the center of the pipe: '+JSON.stringify(pixels));
        assert.ok(gap(pixels.throughCube[1],pixels.backRemoved[1])>30,'Exposed pipe must remain visible beside the structure: '+JSON.stringify(pixels));
        assert.ok(gap(pixels.loweredCube[0],pixels.front[0])>30,'Pipe must occlude the structure when it passes in front: '+JSON.stringify(pixels));
        evidence.at(-1).occlusionPixels=pixels;
      }
    }
    await page.locator('[data-sp-action="workbench"]').click();
    assert.equal((await pipelineRuntime(planId)).objects[0].show,true);
    assert.deepEqual((await plans())[0],originalPlan);
    return evidence;
  });
  await check('directory-edit-roundtrip-and-revision-save',async()=>{
    const row=await openDirectoryRow();await row.locator('[data-action="item-edit"]').click();await panel().waitFor({state:'visible'});
    assert.equal(await field('diameter').inputValue(),'1000');assert.equal(await field('cover').inputValue(),'1');assert.equal(await field('color-text').inputValue(),'#ffad42');assert.notEqual(await field('feature').inputValue(),'');
    await field('name').fill('管线验收 · 已编辑');await field('color-text').fill('#59dbff');await preview(true);await collide(/发现 \d+ 处疑似碰撞（模型范围重叠）/);const saved=await saveWithCollision();
    assert.equal(saved.id,planId);assert.equal(saved.revision,2);assert.equal(saved.name,'管线验收 · 已编辑');assert.equal(saved.color,'#59dbff');return {revision:saved.revision,id:saved.id};
  });
  await check('native-cadimport-ring-explicit-selection-and-cancel',async()=>{
    await field('file').setInputFiles({name:'Pipeline-ring.cadimport',mimeType:'application/json',buffer:cadimport});await idle();assert.equal(await field('feature').inputValue(),'');assert.equal(await field('feature').locator('option').count(),2);
    await field('feature').selectOption({index:1});assert.match(await field('feature-info').innerText(),/闭合环线/);await pickReference(-30,-25);await action('align').click();await preview();await collide(/1 个工程模型范围未与管体重叠/);
    await screenshot('04-cadimport-ring');await dialogAction(()=>action('cancel').click(),true);assert.equal((await plans()).length,1);return {closedRingPreviewed:true,facesExcluded:true,unsavedPreviewDiscarded:true};
  });
  await check('presentation-return-and-permanent-native-delete',async()=>{
    await page.locator('#returnScenePresentation').click();await page.locator('body.scene-presentation-open').waitFor({state:'attached'});await frames();assert.equal((await pipelineRuntime(planId)).objects[0].show,true);await screenshot('05-presentation');
    await page.locator('[data-sp-action="workbench"]').click();const row=await openDirectoryRow();const responsePromise=page.waitForResponse(response=>response.url().endsWith('/__underground-pipelines')&&response.request().method()==='POST');
    const prompt=await dialogAction(()=>row.locator('[data-action="item-remove"]').click(),true);assert.match(prompt,/删除地下管线/);const response=await responsePromise;assert.equal(response.status(),200,await response.text());
    await row.waitFor({state:'detached'});assert.equal((await plans()).length,0);await frames();assert.equal((await pipelineRuntime(planId)).objects.length,0);
    await page.reload({waitUntil:'domcontentloaded'});await ready();assert.equal((await plans()).length,0);assert.equal((await records()).filter(record=>record.id===photoId||record.id===modelId).length,2);
    return {deletedAfterRefresh:true,originalPhotographAndModelRetained:true};
  });
  report.renderErrors=await page.evaluate(()=>window.__pipelineRenderErrors??[]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.renderErrors,[]);report.passed=true;
} catch(error) {
  report.error=String(error.stack||error);console.error(error);if(checkInProgress?.status==='running'){checkInProgress.status='failed';checkInProgress.error=report.error;}
  if(page){try{report.failureUi=await page.evaluate(()=>({status:document.querySelector('[data-upp="status"]')?.textContent,collision:document.querySelector('[data-upp="collision"]')?.textContent,modelStatus:document.querySelector('#modelLoadStatus')?.textContent,tilesStatus:document.querySelector('#tilesQualityStatus')?.textContent,body:document.body.className}));await screenshot('failure');}catch{}}
  process.exitCode=1;
} finally {
  report.finishedAt=new Date().toISOString();report.passedChecks=report.checks.filter(check=>check.status==='passed').length;await persistReport();await browser?.close();await server?.close();console.log(JSON.stringify({passed:report.passed,checks:report.passedChecks,report:join(output,'report.json')}));
}
