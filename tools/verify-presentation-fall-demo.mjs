/** Real presentation controls and Cesium entities, with isolated equipment and accounts.
 * checkPresentedCrane and captureCompiledViewer can also be used by a GET-only
 * compiled-build verifier. This script never seeds an existing server or project. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

const projectId = 'safety:project';
const panel = page => page.locator('.sp-fall-demo');
const action = (page, name) => panel(page).locator(`[data-sp-fall-action="${name}"]`);
const range = (page, name) => panel(page).locator(`[data-sp-fall-input="${name}"]`);
const entry = (page, id) => page.locator(`[data-sp-fall="machine:${id}"]`);
const headers = { 'X-Cesium-Library': '1' };

export async function captureCompiledViewer(page) {
  // Observe the real Viewer from this page only. Production deliberately has no debug global.
  await page.addInitScript(() => {
    const define = Object.defineProperties;
    Object.defineProperties = function(target, descriptors) {
      if (descriptors.cesiumWidget?.get && descriptors.dataSources?.get && descriptors.baseLayerPicker?.get && descriptors.entities?.get) {
        Object.defineProperties = define;
        const get = descriptors.dataSources.get;
        descriptors = { ...descriptors, dataSources: { ...descriptors.dataSources, get() {
          window.__fallAcceptanceViewer ||= this;
          return get.call(this);
        } } };
      }
      return define(target, descriptors);
    };
  });
}

async function checkClosed(page, presentation = true) {
  await page.waitForFunction(expected => {
    const view = window.__fallAcceptanceViewer;
    const visible = document.querySelector('.sp-fall-demo')?.getClientRects().length;
    return document.body.classList.contains('scene-presentation-open') === expected && !visible
      && view.dataSources.getByName('机械倾覆运动演示（只读副本）').length === 0;
  }, presentation, { timeout: 15000 });
}

async function openCrane(page, id) {
  await entry(page, id).click();
  await panel(page).waitFor({ state:'visible' });
  await page.waitForFunction(id => {
    const v = window.__fallAcceptanceViewer, prefix = 'rail-safety:fall-demo:' + id;
    const sources = v.dataSources.getByName('机械倾覆运动演示（只读副本）');
    return document.body.classList.contains('scene-presentation-open') && sources.length === 1
      && sources[0].entities.getById(prefix + ':model')?.model
      && sources[0].entities.getById(prefix + ':pivot')?.polyline?.positions.getValue(v.clock.currentTime).length === 2;
  },id,{ timeout:45000 });
}

async function clickOriginalCrane(page,id) {
  // Pre-pick the rendered mesh on the actual canvas, then dispatch a trusted
  // browser click at that point. Decorative overlays and labels are excluded.
  const point=await page.evaluate(async id=>{
    const workspace=window.__managementWorkspace,viewer=workspace.viewer;
    const original=workspace.openMachineryDocuments;
    window.__fallDocumentOpens=0;
    workspace.openMachineryDocuments=function(...args){window.__fallDocumentOpens++;return original.apply(this,args);};
    const entity=viewer.dataSources.getByName('施工机械')[0].entities.getById('machinery:'+id);
    const center=viewer.scene.cartesianToCanvasCoordinates(entity.position.getValue(viewer.clock.currentTime));
    const rect=viewer.canvas.getBoundingClientRect();
    for (const radius of [0,3,7,13,21,33,48,68,90]) {
      for (let step=0;step<(radius?12:1);step++) {
        const offset=step*Math.PI/6;
        const local={x:center.x+radius*Math.cos(offset),y:center.y+radius*Math.sin(offset)};
        const x=rect.left+local.x,y=rect.top+local.y;
        if(document.elementFromPoint(x,y)===viewer.canvas && viewer.scene.pick(local)?.id===entity)return {x,y};
      }
    }
  },id);
  assert(point,'No exposed original crane mesh was found under a clickable canvas pixel');
  await page.mouse.click(point.x,point.y);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const result=await page.evaluate(()=>({documentOpens:window.__fallDocumentOpens,
    workbenchPanel:window.__managementWorkspace.railSafety.isOpen, presentation:document.body.classList.contains('scene-presentation-open')}));
  assert.deepEqual(result,{documentOpens:0,workbenchPanel:false,presentation:true});
  return result;
}

async function setSlider(page, field, value) {
  const slider = range(page,field);
  if (await slider.getAttribute('type') === 'number') {
    await slider.fill(String(value)); await slider.press('Tab');
  } else {
    await slider.focus(); await slider.press('Home');
    for(let count=0; count<value; count++) await slider.press('ArrowRight');
  }
  assert.equal(Number(await slider.inputValue()),value);
}

async function supportGeometry(page, id, state, boomBearing) {
  return page.evaluate(({ id, placement, boomBearing }) => {
    const viewer = window.__fallAcceptanceViewer, time = viewer.clock.currentTime;
    const source = viewer.dataSources.getByName('机械倾覆运动演示（只读副本）')[0];
    const line = source.entities.getById('rail-safety:fall-demo:' + id + ':pivot').polyline.positions.getValue(time);
    const original = viewer.dataSources.getByName('施工机械')[0].entities.getById('machinery:' + id);
    const station = original.position.getValue(time);
    const rad = Math.PI/180, lon = placement.longitude*rad, lat = placement.latitude*rad;
    const [a,b] = line.map(p => {
      const x=p.x-station.x, y=p.y-station.y, z=p.z-station.z;
      return [-Math.sin(lon)*x+Math.cos(lon)*y, -Math.sin(lat)*Math.cos(lon)*x-Math.sin(lat)*Math.sin(lon)*y+Math.cos(lat)*z];
    });
    const east = Math.sin(boomBearing*rad), north = Math.cos(boomBearing*rad);
    const dx=b[0]-a[0], dy=b[1]-a[1], length=Math.hypot(dx,dy);
    return { length, angle:Math.acos(Math.min(1,Math.abs((dx*east+dy*north)/length)))/rad,
      endpointOffsets:[a,b].map(p=>p[0]*east+p[1]*north) };
  },{id,placement:state.placement,boomBearing});
}

export async function checkPresentedCrane(page, record, outputDirectory) {
  const { id, machinery } = record;
  const manifest = await page.evaluate(async () => {
    const response = await fetch('/machinery/crane/manifest.json');
    if(!response.ok) throw Error('Crane manifest returned '+response.status);
    return response.json();
  });
  const axis = manifest.config.boom.axis;
  const expected = (Math.atan2(axis[2],axis[0])*180/Math.PI + machinery.placement.heading + machinery.parameters.boom_rotation_deg + 720)%360;
  // Aim the camera away before opening the row directly. The in-panel locate
  // action must bring this original station back onto the clickable scene.
  await page.evaluate(id=>{
    const v=window.__fallAcceptanceViewer,c=v.camera;
    const model=v.dataSources.getByName('施工机械')[0].entities.getById('machinery:'+id);
    const p=model.position.getValue(v.clock.currentTime), C=p.constructor;
    c.cancelFlight();
    const away=C.normalize(C.subtract(c.positionWC,p,new C()),new C());
    const right=C.normalize(C.cross(away,Math.abs(away.z)<.95?C.UNIT_Z:C.UNIT_X,new C()),new C());
    const up=C.cross(right,away,new C());
    c.setView({destination:c.positionWC.clone(),orientation:{direction:away,up}});v.scene.requestRender();
  },id);
  await openCrane(page,id);
  await page.waitForFunction(()=>document.querySelector('[data-sp-fall-action="play"]').textContent==='暂停',undefined,{timeout:10000});
  const displayed = Number(await range(page,'direction').inputValue());
  assert(Math.abs(((displayed-expected+540)%360)-180)<=0.51, JSON.stringify({expected,displayed}));
  const support = await supportGeometry(page,id,machinery,expected);
  assert(support.length>0.1 && Math.abs(support.angle-90)<0.001 && support.endpointOffsets.every(offset=>offset>0), JSON.stringify(support));
  const stationOnCanvas=()=>page.evaluate(id=>{
    const v=window.__fallAcceptanceViewer,c=v.camera;
    const model=v.dataSources.getByName('施工机械')[0].entities.getById('machinery:'+id);
    const p=model.position.getValue(v.clock.currentTime),C=p.constructor;
    if(C.dot(C.subtract(p,c.positionWC,new C()),c.directionWC)<=0) return false;
    const screen=v.scene.cartesianToCanvasCoordinates(p),rect=v.canvas.getBoundingClientRect();
    return !!screen && screen.x>=0 && screen.y>=0 && screen.x<rect.width && screen.y<rect.height;
  },id);
  assert.equal(await stationOnCanvas(),false,'Opening the controls unexpectedly moved the camera');
  await action(page,'locate').click();
  assert(await stationOnCanvas(),'Locate did not bring the selected crane into the scene');
  if(outputDirectory) await page.screenshot({ path:join(outputDirectory,'in-display-crane.png'), timeout:30000 });
  // Set a known angle, play, pause, and observe real entity motion and a stable paused pose.
  await setSlider(page,'angle',3);
  const orientation = () => page.evaluate(id => {
    const v=window.__fallAcceptanceViewer, source=v.dataSources.getByName('机械倾覆运动演示（只读副本）')[0];
    const q=source.entities.getById('rail-safety:fall-demo:'+id+':model').orientation.getValue(v.clock.currentTime);
    return [q.x,q.y,q.z,q.w];
  },id);
  const initial=await orientation();
  await action(page,'play').click();
  await page.waitForFunction(() => Number(document.querySelector('[data-sp-fall-input="angle"]').value)>=8,undefined,{timeout:10000});
  await action(page,'play').click();
  const paused=Number(await range(page,'angle').inputValue());
  const changed=await orientation();
  assert.notDeepEqual(changed,initial,'Rendered crane did not move during playback');
  await page.waitForTimeout(350);
  assert.equal(Number(await range(page,'angle').inputValue()),paused,'Pause did not stop the angle');
  await setSlider(page,'direction',5); await setSlider(page,'angle',4);
  const directionInput=range(page,'direction');await directionInput.fill('999');await directionInput.press('Tab');
  assert.equal(Number(await directionInput.inputValue()),5,'Invalid direction should restore the last accepted bearing on blur');
  await action(page,'reset').click(); assert.equal(Number(await range(page,'angle').inputValue()),0);
  // A list refresh replaces the trigger button. Esc should find its current incarnation.
  if (await page.evaluate(()=>!!window.__managementWorkspace)) await page.evaluate(()=>window.__managementWorkspace.refreshMachineryContext());
  await page.keyboard.press('Escape'); await checkClosed(page);
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.spFall),'machine:'+id);
  return {expected,displayed,support,paused,explicitLocateFramed:true,escapeKeptPresentation:true};
}

async function run() {
  const output = resolve(process.env.PRESENTATION_FALL_OUT || 'output/presentation-fall-demo/browser');
  await mkdir(output,{recursive:true}); await mkdir('tmp',{recursive:true});
  const dataRoot=await mkdtemp(resolve('tmp/presentation-fall-'));
  for(const key of ['CESIUM_DATA_DIR','CESIUM_MANAGEMENT_DATA_DIR','CESIUM_SAFETY_DATA_DIR']) process.env[key]=dataRoot;
  const report = { classification:'real-presentation-isolated-two-cranes-and-restricted-accounts',
    checks:[], pageErrors:[], userWrites:[], startedAt:new Date().toISOString() };
  let server,browser,reader,page,active;
  const check = async (name,fn) => {
    active={name,status:'running'};report.checks.push(active);
    active.evidence=await fn();active.status='passed';console.log('PASS',name);
  };
  try {
    const modulePath=process.env.PLAYWRIGHT_MODULE || pathToFileURL(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href;
    const { chromium }=await import(modulePath);
    const options=process.env.BROWSER_LAUNCH_OPTIONS ? (await import(pathToFileURL(resolve(process.env.BROWSER_LAUNCH_OPTIONS)).href)).default
      : {headless:true,executablePath:process.env.BROWSER_EXECUTABLE || undefined,args:['--use-gl=angle','--use-angle=d3d11']};
    server=await createServer({cacheDir:process.env.CESIUM_VITE_CACHE_DIR||'.vite/presentation-fall',server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false,watch:null}});
    await server.listen();const base='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch(options);
    const owner=await browser.newContext();reader=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
    const command=async(type,payload,extra={})=>{
      const r=await owner.request.post(base+'/__management/commands',{headers,timeout:120000,data:{projectId,type,payload,idempotencyKey:crypto.randomUUID(),...extra}});
      assert.equal(r.status(),200,await r.text());return r.json();
    };
    const snapshot=async()=>{const r=await owner.request.get(base+'/__management/state?projectId='+projectId);assert.equal(r.status(),200);return r.json();};
    const resource=async id=>(await snapshot()).collections.resources.find(row=>row.id===id);
    const ids=['presentation-crane-a','presentation-crane-b','presentation-pile'];
    for(const [index,id] of ids.entries()) {
      const assetId=index===2?'pile':'crane';
      const manifest=JSON.parse(await readFile(resolve('public/machinery',assetId,'manifest.json'),'utf8'));
      const parameters=Object.fromEntries(manifest.config.parameters.map(p=>[p.key,p.unit==='°'?p.original:p.original*4]));
      const state={schemaVersion:1,assetId,assetVersion:manifest.version,proportional:true,parameters,
        placement:{longitude:116.391+index*.0004,latitude:39.907,height:1,heading:23+index*44},visible:true};
      await command('resource.create',{name:['甲吊机','乙吊机','对照桩机'][index],equipmentCode:id,kind:'equipment',quantity:1,unit:'台'},{id});
      await command('machinery.save',{machinery:state},{id,expectedRevision:1});
      console.log('Prepared isolated model',id);
    }
    await command('resource.create',{name:'待布置吊机',equipmentCode:'unplaced',kind:'equipment',quantity:1,unit:'台'},{id:'unplaced'});
    const password='Presentation-Demo-'+crypto.randomUUID();
    const member='presentation-reader';
    const readerAccess=enabled=>({username:member,displayName:'隔离展示查看人员',roles:['viewer'],resourceAccess:{models:enabled,files:false,media:false}});
    await command('member.save',{username:'presentation-owner',displayName:'隔离展示管理员',password,roles:['owner']});
    await command('member.save',{...readerAccess(true),password});
    async function login(context,username) {
      const r=await context.request.post(base+'/__management/session',{headers,data:{username,password,projectId}});assert.equal(r.status(),200,await r.text());
    }
    await login(owner,'presentation-owner'); await login(reader,member);
    const stateA=await resource(ids[0]);
    page=await reader.newPage();await captureCompiledViewer(page);
    page.on('pageerror',e=>report.pageErrors.push(e.message));
    page.on('request',r=>{if (!['GET','HEAD','OPTIONS'].includes(r.method()) && new URL(r.url()).pathname.startsWith('/__management/')) report.userWrites.push({method:r.method(),path:new URL(r.url()).pathname});});
    const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
    await reader.route('**/__basemap/**',route=>route.fulfill({contentType:'image/png',body:Buffer.from(pixel,'base64')}));
    await page.goto(base+'/?screen=display',{waitUntil:'commit',timeout:60000});
    await page.waitForFunction(()=>window.__managementWorkspace?.ui.getSnapshot()?.projectId && window.__fallAcceptanceViewer,undefined,{timeout:180000});
    const refresh=()=>page.evaluate(()=>window.__managementWorkspace.refreshMachineryContext());
    await check('models-only-account-and-original-locate',async()=>{
      const perms=await page.evaluate(()=>window.__managementWorkspace.ui.getSnapshot().session.permissions);
      assert(perms.includes('models')&&!perms.includes('files')&&!perms.includes('resource'),String(perms));
      const locate=page.locator(`[data-sp-object="machine:${ids[0]}"]`); await locate.click();
      await checkClosed(page);assert(await entry(page,ids[0]).isEnabled());assert(await entry(page,ids[1]).isEnabled());
      assert(await page.locator(`[data-sp-object="machine:${ids[2]}"]`).isEnabled()); assert.equal(await entry(page,'unplaced').count(),0);
      await page.waitForFunction(()=>!window.__fallAcceptanceViewer.camera._currentFlight,undefined,{timeout:5000});
      const mapClick=await clickOriginalCrane(page,ids[0]);
      const gl=await page.evaluate(()=>{const g=window.__fallAcceptanceViewer.canvas.getContext('webgl2');return g.getParameter(g.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);});
      return {modelRead:true,files:false,resourceEdit:false,mapClick,renderer:gl};
    });
    await check('visible-display-geometry-playback-manual-and-escape',()=>checkPresentedCrane(page,stateA,output));
    await check('external-hide-clears-the-active-copy',async()=>{
      await openCrane(page,ids[0]);
      const current=await resource(ids[0]);
      await command('machinery.save',{machinery:{...current.machinery,visible:false}},{id:current.id,expectedRevision:current.revision});await refresh();await checkClosed(page);
      assert.equal(await page.locator(`[data-sp-fall="machine:${ids[0]}"]:visible:enabled`).count(),0);
      const hidden=await resource(ids[0]);await command('machinery.save',{machinery:{...hidden.machinery,visible:true}},{id:hidden.id,expectedRevision:hidden.revision});await refresh();
    });
    await check('switch-cranes-and-presentation-views',async()=>{
      await page.setViewportSize({width:1366,height:768});
      await openCrane(page,ids[0]);await openCrane(page,ids[1]);
      await page.screenshot({path:join(output,'switch-cranes-1366x768.png')});
      await page.locator('[data-sp-view="overview"]').click();await checkClosed(page);
      await page.locator('[data-sp-view="machinery"]').click();await openCrane(page,ids[0]);
      await action(page,'close').click(); await checkClosed(page);
    });
    await check('pagehide-releases-copy-without-leaving-display',async()=>{
      await openCrane(page,ids[1]);
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
      await checkClosed(page);
    });
    await check('close-display-and-existing-workbench-demo',async()=>{
      await openCrane(page,ids[0]);await page.locator('.sp-header [data-sp-action="workbench"]').click();await checkClosed(page,false);
      const nav=page.locator('.function-centers');if(!await nav.isVisible())await page.locator('.function-centers-toggle').click();
      const tab=page.locator('.tab[data-tab="rail-safety"]'),group=page.locator('details.function-center').filter({has:tab});
      if(await group.getAttribute('open')===null) await group.locator(':scope > summary').click();
      await tab.click();const rail=page.locator('.rail-safety-panel');await rail.locator('[data-action="tab-machine"]').click();
      await rail.locator('[data-role="selection"]').selectOption(ids[1]);await rail.locator('[data-action="section-analysis"]').click();
      await rail.locator('[data-action="fall-start"]').click();await rail.locator('[data-fall="angle"]').waitFor({state:'visible'});
      await rail.locator('[data-action="fall-stop"]').click();await checkClosed(page,false);
      await page.locator('#returnScenePresentation').click();await checkClosed(page,true);
    });
    await check('permission-revocation-clears-active-demo',async()=>{
      await openCrane(page,ids[0]);const row=(await snapshot()).members.find(r=>r.username===member);
      await command('member.save',readerAccess(false),{expectedRevision:row.revision});await refresh();await checkClosed(page);
      assert.equal(await page.locator('[data-sp-fall]:visible:enabled').count(),0);
    });
    assert.deepEqual(report.userWrites,[]);assert.deepEqual(report.pageErrors,[]);report.result='passed';
  } catch(error) {
    report.result='failed';report.error=String(error.stack || error);if(active?.status==='running')active.status='failed';process.exitCode=1;
    console.error(error);await page?.screenshot({path:join(output,'failure.png'),timeout:8000}).catch(()=>{});
  } finally {
    report.finishedAt=new Date().toISOString();await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));
    await browser?.close();await server?.close();
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await run();
