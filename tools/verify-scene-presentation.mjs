/** Read-only presentation acceptance against an already-running isolated Vite candidate.
 * BASE_URL defaults to http://127.0.0.1:5290. PLAYWRIGHT_MODULE,
 * BROWSER_EXECUTABLE and PRESENTATION_OUT may select installed runtimes/output.
 * Uses software WebGL and an empty isolated project; never point at production.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const base = (process.env.BASE_URL || 'http://127.0.0.1:5290').replace(/\/$/,'');
const output = resolve(process.env.PRESENTATION_OUT || 'output/presentation-continuity-20261202');
const report = {classification:'isolated-real-workbench-and-synthetic-presentation-component',base,startedAt:new Date().toISOString(),checks:[],screenshots:[],pageErrors:[],httpErrors:[],businessWrites:[],viewPreferenceWrites:[],startupWrites:[],limitations:['Software WebGL and empty isolated project; fixture records are synthetic. No real project or media acceptance.']};
let browser, context, page, monitorWrites = false, phase = 'startup';
async function playwright() {
  const candidates = process.env.PLAYWRIGHT_MODULE ? [process.env.PLAYWRIGHT_MODULE] : ['playwright',...(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES?[join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,'playwright')]:[]),join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')];
  for(const candidate of candidates)try{return require(candidate);}catch(e){if(e.code==='ERR_REQUIRE_ESM')return import(isAbsolute(candidate)?pathToFileURL(candidate).href:candidate);if(e.code!=='MODULE_NOT_FOUND')throw e;}
  throw new Error('Set PLAYWRIGHT_MODULE to an installed Playwright package.');
}
async function save(){await writeFile(join(output,'scene-presentation-report.json'),JSON.stringify(report,null,2));}
async function shot(name){const path=join(output,name+'.png');await page.screenshot({path,animations:'disabled',timeout:10000});report.screenshots.push(path);}
async function check(name,run){phase=name;const item={name,status:'running'};report.checks.push(item);try{item.evidence=await run();item.status='passed';console.log('PASS',name);}catch(e){item.status='failed';item.error=String(e.stack||e);console.error('FAIL',name,e.message);await shot('failure-'+name.replace(/[^a-z0-9-]+/gi,'-')).catch(()=>{});}await save();}
async function frames(){await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));}
async function reachable(locator,label,{scroll=true}={}){
  if(scroll)await locator.scrollIntoViewIfNeeded();
  const state=await locator.evaluate(el=>{const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return{rect:r.toJSON(),inside:r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1,hit:hit===el||el.contains(hit),hitElement:hit?.id||String(hit?.className||hit?.tagName)};});
  assert(state.inside&&state.hit,`${label} clipped or covered: ${JSON.stringify(state)}`);return state;
}
async function openEntry(){if(!await page.locator('.function-centers').isVisible())await page.locator('.function-centers-toggle').click();await page.locator('#openScenePresentation').click();await page.locator('.scene-presentation').waitFor({state:'visible'});await frames();}
async function closeWorkbenchDrawer(){if(await page.locator('.function-centers-toggle').isVisible()&&await page.locator('.function-centers').isVisible())await page.locator('.function-centers-close').click();}
async function openTab(id){if(await page.locator('.scene-presentation').isVisible())await page.locator('.sp-header [data-sp-action="workbench"]').click();if(!await page.locator('.function-centers').isVisible())await page.locator('.function-centers-toggle').click();const button=page.locator(`.tab[data-tab="${id}"]`),group=page.locator('.function-center').filter({has:button});if(await group.getAttribute('open')===null)await group.locator(':scope > summary').click();await button.click();await page.locator(`.panel.active[data-panel="${id}"]`).waitFor({state:'attached'});await frames();}
async function cameraState(){return page.evaluate(()=>{const v=window.__managementWorkspace.viewer,c=v.camera,xyz=p=>[p.x,p.y,p.z];return{position:xyz(c.positionWC),direction:xyz(c.directionWC),up:xyz(c.upWC),inputs:v.scene.screenSpaceCameraController.enableInputs,sameViewer:v===window.__spProbe.viewer,sameCanvas:v.canvas===window.__spProbe.canvas};});}
function sameCamera(a,b){for(const key of ['position','direction','up'])for(let i=0;i<3;i++)assert(Math.abs(a[key][i]-b[key][i])<1e-6,`${key} changed: ${JSON.stringify({a,b})}`);assert(b.sameViewer&&b.sameCanvas&&b.inputs,'Viewer/canvas or camera interaction changed');}
async function setTop(){await page.locator('.scene-presentation').evaluate(el=>{el.scrollTop=0;});await frames();}
async function assertNoCentralSummary(){
 assert.equal(await page.locator('.sp-center-heading,.sp-kpis,[data-sp-project],[data-sp-kpis],.sp-center h1,.sp-center h2').count(),0,'The removed central project heading or four KPI cards returned');
}
async function assertSideStats(total,status,entities,pipelines=total==='—'?'—':0){
 await assertNoCentralSummary();
 assert.equal(await page.locator('.sp-donut-hole > strong').textContent(),String(total));
 assert.deepEqual(await page.locator('[data-sp-status] strong').allTextContents(),status.map(String));
 if(entities)assert.deepEqual(await page.locator('[data-sp-entities] strong').allTextContents(),[...entities,pipelines].map(String));
}
async function effectsState(target=page){return target.evaluate(()=>({
 ...window.spFixture.presentation.effects.diagnostics,
 ...window.spFixture.animationProbe.snapshot(),
 paused:window.spFixture.presentation.root.classList.contains('is-motion-paused'),
 reduced:window.spFixture.presentation.root.classList.contains('is-motion-reduced'),
}));}
async function waitForEffects(running,target=page){await target.waitForFunction(expected=>window.spFixture.presentation.effects.diagnostics.running===expected,running,{polling:50});}
async function assertEffectsStopped(label){
 await waitForEffects(false);await page.waitForTimeout(80);
 const before=await effectsState();await page.waitForTimeout(250);const after=await effectsState();
 assert.equal(after.frames,before.frames,label+' kept advancing frames');
 assert.equal(after.clears,before.clears,label+' kept redrawing the canvas');
 assert.equal(after.pendingFrames,0,label+' retained an animation-frame request');
 return after;
}
async function canvasBudget(target=page){return target.locator('canvas.sp-atmosphere').evaluate(canvas=>{
 const r=canvas.getBoundingClientRect(),d=window.spFixture.presentation.effects.diagnostics;
 return {width:canvas.width,height:canvas.height,pixels:canvas.width*canvas.height,cssWidth:r.width,cssHeight:r.height,devicePixelRatio,pixelRatio:d.pixelRatio,particleCount:d.particleCount};
});}
async function waitForCanvasResize(target){
 await target.waitForFunction(()=>{
  const canvas=document.querySelector('canvas.sp-atmosphere'),r=canvas.getBoundingClientRect(),d=window.spFixture.presentation.effects.diagnostics;
  return Math.abs(d.width-r.width)<1&&Math.abs(d.height-r.height)<1;
 },undefined,{polling:50,timeout:3000});
}
function assertCanvasBudget(state){
 assert(state.width>0&&state.height>0&&state.cssWidth>0&&state.cssHeight>0,'Particle canvas has no visible drawing surface');
 assert(state.width<=4096&&state.height<=4096,'Particle canvas exceeds its dimension cap');
 assert(state.pixels<=2600000,'Particle canvas exceeds its total pixel budget');
 assert(state.pixelRatio>0&&state.pixelRatio<=1.25,'Particle canvas exceeds its DPR cap');
 assert(state.particleCount>0&&state.particleCount<=72,'Particle count exceeds its budget');
 assert(Math.abs(state.width-state.cssWidth*state.pixelRatio)<=2&&Math.abs(state.height-state.cssHeight*state.pixelRatio)<=2,'Canvas backing store does not match its displayed size and effective DPR: '+JSON.stringify(state));
}

await mkdir(output,{recursive:true});
try{
 const {chromium}=await playwright();
 const executable=process.env.BROWSER_EXECUTABLE||[process.env['ProgramFiles(x86)']&&join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),process.env.ProgramFiles&&join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe')].filter(Boolean).find(existsSync);
 browser=await chromium.launch({headless:true,...executable?{executablePath:executable}:{},args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});report.browserVersion=browser.version();
 context=await browser.newContext({viewport:{width:1920,height:1080}});
 await context.route('**/__basemap/**',r=>r.fulfill({status:200,contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==','base64')}));
 page=await context.newPage();page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(30000);
 page.on('pageerror',e=>report.pageErrors.push({phase,message:e.message}));
 page.on('response',r=>{if(r.status()>=400)report.httpErrors.push({phase,status:r.status(),url:r.url()});});
 page.on('request',r=>{if(!['GET','HEAD','OPTIONS'].includes(r.method())&&new URL(r.url()).pathname.startsWith('/__')){const item={phase,method:r.method(),url:r.url()};if(!monitorWrites)report.startupWrites.push(item);else if(new URL(r.url()).pathname==='/__library/view')report.viewPreferenceWrites.push(item);else report.businessWrites.push(item);}});
 await page.goto(base,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.__managementWorkspace?.viewer&&window.__managementWorkspace?.ui?.getSnapshot()?.projectId);
 await page.locator('#openScenePresentation').waitFor();
 await page.evaluate(()=>{const v=window.__managementWorkspace.viewer;v.camera.cancelFlight();window.__spProbe={viewer:v,canvas:v.canvas};});
 await frames();monitorWrites=true;
 await check('entry, empty scene and Escape preserve Viewer and camera',async()=>{
  const before=await cameraState();await openEntry();
  await assertSideStats(0,[0,0,0],[0,0,0,0]);
  assert(!(await page.locator('[data-sp-state]').textContent()).includes('正在读取'),'Ready empty scene retained a loading message');
  assert.equal(await page.locator('[data-sp-object]').count(),0);
  assert(await page.locator('[data-sp-action="workbench"]').evaluate(el=>el===document.activeElement));
  sameCamera(before,await cameraState());await page.keyboard.press('Escape');
  assert(await page.locator('.scene-presentation').isHidden());
  assert(await page.locator('#openScenePresentation').evaluate(el=>el===document.activeElement));
  sameCamera(before,await cameraState());return{emptySideTotal:0,centralHeadingAndKpisRemoved:true,sameViewerAndCanvas:true,focusRestored:true};
 });
 for(const size of [{width:3440,height:1440},{width:1920,height:1080},{width:1440,height:900},{width:1366,height:768},{width:1024,height:768},{width:390,height:844},{width:360,height:800},{width:667,height:375}]){
  const key=`${size.width}x${size.height}`;await page.setViewportSize(size);if(await page.locator('.scene-presentation').isHidden())await openEntry();await setTop();
  await check(key+' six-panel layout and accessible scene',async()=>{
   await assertSideStats(0,[0,0,0],[0,0,0,0]);
   const state=await page.evaluate(()=>{const root=document.querySelector('.scene-presentation'),center=document.querySelector('.sp-center'),r=center.getBoundingClientRect(),frame=document.querySelector('.sp-scene-frame').getBoundingClientRect();const x=r.left+r.width/2,y=Math.max(0,Math.min(innerHeight-10,frame.top+Math.min(65,frame.height/2)));const hit=document.elementFromPoint(x,y);return{documentWidth:document.documentElement.scrollWidth,rootWidth:root.scrollWidth,viewport:innerWidth,panelCount:document.querySelectorAll('.sp-panel').length,center:r.toJSON(),sceneHit:hit?.tagName,sceneHitClass:String(hit?.className||''),canvasHit:hit===window.__managementWorkspace.viewer.canvas,point:{x,y}};});
   assert.equal(state.panelCount,6);assert(state.documentWidth<=size.width&&state.rootWidth<=size.width,'Horizontal overflow');assert(state.canvasHit,`Center gesture point is covered: ${JSON.stringify(state)}`);
   await reachable(page.locator('.sp-header [data-sp-action="workbench"]'),'Exit button');
   for (const selector of ['[data-sp-view="pipelines"]','[data-sp-view="machinery"]','[data-sp-view="overview"]','[data-sp-live]','[data-sp-basemap]']) {
    const control = page.locator(selector);
    await control.evaluate(el => el.scrollIntoView({block:'center', inline:'nearest'}));
    await reachable(control, selector, {scroll:false});
   }
   await setTop();
   await page.locator('[data-sp-effects]').evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest'}));await frames();
   await reachable(page.locator('[data-sp-effects]'),'Pause particle animation',{scroll:false});await setTop();
   const decoration=await page.evaluate(()=>[...document.querySelectorAll('canvas.sp-atmosphere,svg.sp-chassis')].map(el=>({tag:el.tagName,hidden:el.getAttribute('aria-hidden'),pointerEvents:getComputedStyle(el).pointerEvents,tabIndex:el.tabIndex})));
   assert.equal(decoration.length,2,'Expected one particle surface and one chassis frame');
   assert(decoration.every(el=>el.hidden==='true'&&el.pointerEvents==='none'&&!(el.tabIndex>=0)),'Decorative layers must be inert for pointer and keyboard input');
   for(const label of ['data','safety']){const button=page.locator(`.sp-header-left [data-sp-action="${label}"]`);if(await button.isVisible())await reachable(button,'Header '+label,{scroll:false});}
   let mobileWheel;
   if(size.width<=760){
    const firstHeading=page.locator('.sp-panel-heading').first(),box=await firstHeading.boundingBox();
    const wheelTarget=box&&box.y+box.height<size.height?firstHeading:page.locator('.sp-header [data-sp-action="workbench"]');
    await wheelTarget.hover();await page.mouse.wheel(0,500);await page.waitForFunction(()=>document.querySelector('.scene-presentation').scrollTop>0,undefined,{timeout:3000});
    mobileWheel=await page.locator('.scene-presentation').evaluate(el=>el.scrollTop);
   }
   const panelDetails=[];
   for(let i=0;i<6;i++){
    const heading=page.locator('.sp-panel-heading').nth(i);
    // A partially visible heading can sit under the sticky header after a real
    // wheel gesture. Center it before checking whether the card is reachable.
    await heading.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest'}));await frames();
    const detail=await reachable(heading,'Panel heading '+(i+1),{scroll:false});panelDetails.push(detail);
   }
   await setTop();await shot('presentation-'+key);return{...state,decoration,panelDetails,mobileWheel};
  });
  await check(key+' native Cesium tools remain clickable',async()=>{
   await setTop();const states=[];
   for(const selector of ['.cesium-geocoder-searchButton','.cesium-sceneModePicker-button3D'])states.push(await reachable(page.locator(selector),'Native '+selector,{scroll:false}));
   const collisions=await page.evaluate(()=>{const toolbar=document.querySelector('.cesium-viewer-toolbar').getBoundingClientRect();return [...document.querySelectorAll('.sp-center-bottom,.sp-header,.sp-panel')].filter(e=>{const r=e.getBoundingClientRect();return Math.min(r.right,toolbar.right)-Math.max(r.left,toolbar.left)>1&&Math.min(r.bottom,toolbar.bottom)-Math.max(r.top,toolbar.top)>1;}).map(e=>({className:e.className,rect:e.getBoundingClientRect().toJSON()}));});
   assert.deepEqual(collisions,[],'Native Cesium tools overlap presentation content');return states;
  });
 }
 await page.setViewportSize({width:1440,height:900});await setTop();
 await check('import shortcut reaches the real HUD workbench and prominent return preserves the scene',async()=>{
  const evidence=[];
  for(const size of [{width:3440,height:1440},{width:1920,height:1080},{width:390,height:844},{width:360,height:800},{width:667,height:375}]){
   await page.setViewportSize(size);await openTab('models');await openEntry();
   const before=await cameraState();
   await page.locator('.sp-scene-actions [data-sp-action="import"]').click();await frames();
   assert(await page.locator('.scene-presentation').isHidden());assert(await page.locator('#workbenchEditorHost').isVisible());
   assert(await page.locator('.panel.active[data-panel="models"]').isVisible(),'Import shortcut did not enter the existing engineering-model importer');
   assert.equal(await page.locator('.panel.active #modelFile').count(),1,'The original model import input was replaced');
   await closeWorkbenchDrawer();
   await reachable(page.locator('#modelDropzone'),'Original engineering-model import dropzone');
   const returnButton=page.locator('#returnScenePresentation');await reachable(returnButton,'Header return to presentation',{scroll:false});
   assert((await returnButton.textContent()).includes('返回展示页'));
   const hud=await page.evaluate(()=>{
    const decorative=['#returnScenePresentation','.function-centers-heading','.active-tool-heading'].map(selector=>{
     const node=document.querySelector(selector);if(!node)return{selector,exists:false};const style=getComputedStyle(node,'::before');return{selector,exists:true,clipPath:style.clipPath,pointerEvents:style.pointerEvents};
    });
    const viewer=window.__managementWorkspace.viewer,r=viewer.canvas.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height*.65);
    return{decorative,documentWidth:document.documentElement.scrollWidth,viewport:innerWidth,canvasHit:hit===viewer.canvas,canvasRect:r.toJSON()};
   });
   assert(hud.decorative.every(layer=>layer.exists&&layer.clipPath.startsWith('polygon(')&&layer.pointerEvents==='none'),'Workbench HUD framing is missing or intercepts input');
   assert(hud.documentWidth<=size.width,'Real workbench overflows horizontally');assert(hud.canvasHit,'Workbench HUD covers map interaction');
   await shot(`import-workbench-${size.width}x${size.height}`);await returnButton.click();await page.locator('.scene-presentation').waitFor({state:'visible'});
   sameCamera(before,await cameraState());await assertSideStats(0,[0,0,0],[0,0,0,0]);
   evidence.push({size,...hud,sameViewerAndCanvas:true,originalImporter:true});
  }
  await page.setViewportSize({width:1440,height:900});await setTop();return evidence;
 });
 await check('display to function center to existing directory and reopen',async()=>{
  const before=await cameraState();await page.locator('.sp-shortcuts [data-sp-action="scene"]').click();
  assert(await page.locator('.scene-presentation').isHidden());
  const group=page.locator('.function-center[data-center="scene"]');assert.notEqual(await group.getAttribute('open'),null);
  await group.locator('[data-center-action="display"]').click();await page.locator('#workbenchDisplayHost .scene-display-panel').waitFor({state:'visible'});
  await openEntry();sameCamera(before,await cameraState());
  await page.locator('.sp-scene-actions [data-sp-action="display"]').click();
  assert(await page.locator('#workbenchDisplayHost').isVisible());assert(await page.locator('[data-dock="display"]').evaluate(el=>el===document.activeElement));
  await openEntry();return{originalDirectoryUsed:true,sameViewerAndCanvas:true};
 });
 await check('keyboard focus and reduced motion',async()=>{
  await page.emulateMedia({reducedMotion:'reduce'});await page.locator('.sp-header [data-sp-action="workbench"]').focus();await page.keyboard.press('Tab');
  const focused=await page.evaluate(()=>{const e=document.activeElement,s=getComputedStyle(e);return{inside:!!e.closest('.scene-presentation'),visible:e.matches(':focus-visible'),outline:s.outlineWidth,duration:s.transitionDuration,animation:s.animationDuration};});
  assert(focused.inside&&focused.visible&&parseFloat(focused.outline)>0);assert(focused.duration.split(',').every(s=>parseFloat(s)<=.01));assert(focused.animation.split(',').every(s=>parseFloat(s)<=.01));
  await reachable(page.locator(':focus'),'Focused presentation control');await shot('presentation-reduced-motion');await page.emulateMedia({reducedMotion:'no-preference'});return focused;
 });
 await check('video AR panel reacquires its real scene-isolation lease after return',async()=>{
  await openTab('cad');
  await page.evaluate(async()=>{const {VideoModelOverlay}=await import('/src/videoModelOverlay.ts');const original=VideoModelOverlay.prototype.setPanelActive;window.__spVideoProbe={prototype:VideoModelOverlay.prototype,original,calls:[]};VideoModelOverlay.prototype.setPanelActive=function(active){const result=original.call(this,active);window.__spVideoProbe.calls.push({active,leaseHeld:typeof this.releasePanelSceneEffects==='function'});return result;};});
  try{
   await openTab('videoar');const entered=await page.evaluate(()=>window.__spVideoProbe.calls.at(-1));assert.deepEqual(entered,{active:true,leaseHeld:true});
   await openEntry();const suspended=await page.evaluate(()=>window.__spVideoProbe.calls.at(-1));assert.deepEqual(suspended,{active:false,leaseHeld:false});
   await page.keyboard.press('Escape');const restored=await page.evaluate(()=>window.__spVideoProbe.calls.at(-1));assert.deepEqual(restored,{active:true,leaseHeld:true});assert(await page.locator('#workbenchEditorHost').isVisible());
   return{entered,suspended,restored,probe:'Calls original method; inspects actual held scene-isolation release function. No video or persisted data created.'};
  }finally{await openTab('cad');await page.evaluate(()=>{const p=window.__spVideoProbe;p.prototype.setPanelActive=p.original;delete window.__spVideoProbe;});}
 });
 await check('sand-table HUD resumes its actual scene stage after return',async()=>{
  await openTab('sandtable');
  const hud=page.locator('#sandPresentationHud');
  if(!await hud.isChecked()){await hud.evaluate(el=>{let parent=el.parentElement;while(parent){if(parent.tagName==='DETAILS')parent.open=true;parent=parent.parentElement;}});await hud.check();}
  const state=()=>page.locator('#sandTableStage').evaluate(el=>({hidden:el.hidden,ariaHidden:el.getAttribute('aria-hidden')}));
  const entered=await state();assert.equal(entered.hidden,false);await openEntry();const suspended=await state();assert.equal(suspended.hidden,true);
  await page.locator('.sp-header [data-sp-action="workbench"]').click();const restored=await state();assert.equal(restored.hidden,false);assert.equal(restored.ariaHidden,'false');assert(await page.locator('#workbenchEditorHost').isVisible());await openTab('cad');return{entered,suspended,restored};
 });
 await check('existing project overview overlay resumes after return',async()=>{
  await openTab('overview');const overview=page.locator('.digital-twin-overview');assert(await overview.isVisible());await openEntry();assert(await overview.isHidden());await page.keyboard.press('Escape');assert(await overview.isVisible());await openTab('cad');return{originalOverviewRestored:true};
 });
 await check('async machinery and rail returns preserve dock and invalidate stale restoration',async()=>{
  const evidence=[];
  for(const [tab,method] of [['machinery','openWorkbenchMachinery'],['rail-safety','openWorkbenchRailSafety']]){
   await openTab('cad');
   await page.evaluate(({method})=>{
    const workspace=window.__managementWorkspace,original=workspace[method];
    const probe=window.__spAsyncProbe={workspace,method,original,defer:false,pending:[],callbacks:0};
    workspace[method]=function(...args){
     const isCurrent=method==='openWorkbenchMachinery'?args[1]:args[0];
     const open=()=>{if(!isCurrent())return false;probe.callbacks++;workspace.workbench.onPanelChange?.(true);return true;};
     if(!probe.defer)return Promise.resolve(open());
     return new Promise(resolve=>probe.pending.push({isCurrent,finish:()=>{const current=isCurrent(),opened=open(),editorAfterCallback=!document.querySelector('#workbenchEditorHost').hidden;resolve(opened);return{current,opened,editorAfterCallback};}}));
    };
   },{method});
   try{
    await openTab(tab);await page.locator('[data-dock="display"]').click();assert(await page.locator('#workbenchDisplayHost').isVisible());
    await page.evaluate(()=>{window.__spAsyncProbe.defer=true;});await openEntry();await page.keyboard.press('Escape');
    await page.waitForFunction(()=>window.__spAsyncProbe.pending.length===1);assert(await page.locator('#workbenchDisplayHost').isVisible());
    const first=await page.evaluate(()=>window.__spAsyncProbe.pending[0].finish());assert(first.current&&first.opened&&first.editorAfterCallback);
    await frames();assert(await page.locator('#workbenchDisplayHost').isVisible(),'Async panel callback overrode the original display dock');
    await openEntry();await page.keyboard.press('Escape');await page.waitForFunction(()=>window.__spAsyncProbe.pending.length===2);
    await openEntry();assert.equal(await page.evaluate(()=>window.__spAsyncProbe.pending[1].isCurrent()),false,'Reentry did not invalidate the earlier restore');
    await page.keyboard.press('Escape');await page.waitForFunction(()=>window.__spAsyncProbe.pending.length===3);
    const newest=await page.evaluate(()=>window.__spAsyncProbe.pending[2].finish());assert(newest.current&&newest.opened);await frames();assert(await page.locator('#workbenchDisplayHost').isVisible());
    await page.locator('[data-dock="editor"]').click();
    const stale=await page.evaluate(()=>window.__spAsyncProbe.pending[1].finish());assert.equal(stale.current,false);assert.equal(stale.opened,false);await frames();
    assert(await page.locator('#workbenchEditorHost').isVisible(),'A stale async response reset the newer dock selection');
    evidence.push({tab,first,newest,stale,probe:'Synthetic delayed API result invokes the real workbench panel-open callback. No machinery or rail data created.'});
   }finally{await page.evaluate(()=>{const p=window.__spAsyncProbe;p.workspace[p.method]=p.original;delete window.__spAsyncProbe;});await openTab('cad');}
  }
  return evidence;
 });
 await check('account and project permissions remain in an independent accessible dialog',async()=>{
  const evidence=[];
  for(const size of [{width:1440,height:900},{width:390,height:844}]){
   await page.setViewportSize(size);await openTab('cad');
   const before=await cameraState();
   await page.evaluate(()=>{const ui=window.__managementWorkspace.ui,snapshot=ui.getSnapshot(),session=ui.getSession();window.__spAccountContext={projectId:snapshot?.projectId,userId:session?.userId,permissions:JSON.stringify([...(session?.permissions||[])].sort())};});
   if(!await page.locator('.function-centers').isVisible())await page.locator('.function-centers-toggle').click();
   const entry=page.locator('#openWorkbenchAccount');await reachable(entry,'Independent account and permission entry');await entry.click();
   const dialog=page.locator('#workbenchAccountDialog');await dialog.waitFor({state:'visible'});
   assert(await dialog.evaluate(el=>el instanceof HTMLDialogElement&&el.open&&el.matches(':modal')),'Account access is not an independent native modal dialog');
   await reachable(dialog.locator('[data-workbench-account-close]'),'Close account and project dialog');
   assert.equal(await page.locator('.management-studio:not(.workbench-account-panel),.safety-dashboard,#mg-header,#mg-nav,#mg-workspace,#mg-scene-workspace').count(),0,'Account access mounted a removed full-screen shell');
   assert(await dialog.evaluate(el=>el.contains(document.activeElement)),'Account dialog did not receive keyboard focus');
   await page.keyboard.press('Tab');assert(await dialog.evaluate(el=>el.contains(document.activeElement)),'Keyboard focus escaped the modal account dialog');
   await shot(`workbench-account-dialog-${size.width}x${size.height}`);await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
   assert(await entry.evaluate(el=>el===document.activeElement),'Closing account dialog did not restore its entry focus');
   const unchanged=await page.evaluate(()=>{const ui=window.__managementWorkspace.ui,snapshot=ui.getSnapshot(),session=ui.getSession(),before=window.__spAccountContext;delete window.__spAccountContext;return{project:snapshot?.projectId===before.projectId,user:session?.userId===before.userId,permissions:JSON.stringify([...(session?.permissions||[])].sort())===before.permissions,managementOpen:window.__managementWorkspace.isOpen,safetyOpen:window.__safetyWorkspace.isOpen};});
   assert(unchanged.project&&unchanged.user&&unchanged.permissions&&!unchanged.managementOpen&&!unchanged.safetyOpen,'Read-only account access changed the permission context or opened a removed workspace');
   sameCamera(before,await cameraState());await closeWorkbenchDrawer();evidence.push({size,...unchanged,sameViewerAndCanvas:true});
  }
  await page.setViewportSize({width:1440,height:900});return evidence;
 });
 await check('standalone field workspace entries and legacy deep links are unreachable',async()=>{
  const inspect=()=>page.evaluate(()=>{
   const visible=el=>{const r=el.getBoundingClientRect(),style=getComputedStyle(el);return r.width>0&&r.height>0&&style.visibility!=='hidden'&&style.display!=='none';};
   return{
    oldEntryCount:document.querySelectorAll('#openSafetyWorkspace,[data-center-action="field"],[data-center-action="management"]').length,
    oldFullscreenRootCount:document.querySelectorAll('.management-studio:not(.workbench-account-panel),.safety-dashboard,#mg-header,#mg-nav,#mg-workspace,#mg-scene-workspace').length,
    visibleEntries:[...document.querySelectorAll('button,a')].filter(el=>visible(el)&&(/现场工作台/.test(el.textContent||'')||/[?&]screen=(safety|management)(?:&|$)/.test(el.getAttribute('href')||''))).map(el=>({text:el.textContent?.trim(),href:el.getAttribute('href')})),
    managementOpen:!!window.__managementWorkspace?.isOpen,safetyOpen:!!window.__safetyWorkspace?.isOpen,
    standaloneClasses:[...document.body.classList].filter(name=>['management-studio-open','management-studio-scene','safety-workspace-open'].includes(name)),
    sharedMachineryAvailable:typeof window.__managementWorkspace?.openWorkbenchMachinery==='function',
    sharedRailAvailable:typeof window.__managementWorkspace?.openWorkbenchRailSafety==='function',
    sharedProjectReady:!!window.__managementWorkspace?.ui?.getSnapshot()?.projectId,
   };
  });
  const validate=state=>{
   assert.equal(state.oldEntryCount,0,'Removed standalone entry remains in the DOM');assert.deepEqual(state.visibleEntries,[],'Standalone workspace remains accessible from a visible entry');
   assert.equal(state.oldFullscreenRootCount,0,'Removed full-screen workspace DOM is still mounted');
   assert(!state.managementOpen&&!state.safetyOpen,'A removed standalone workspace opened');assert.deepEqual(state.standaloneClasses,[]);
   assert(state.sharedMachineryAvailable&&state.sharedRailAvailable&&state.sharedProjectReady,'Shared machinery, rail or project-permission context was removed');
  };
  const initial=await inspect();validate(initial);const beforeDirectOpen=await cameraState();
  const directOpen=await page.evaluate(async()=>{
   const outcomes=[];
   for(const [name,workspace] of [['management',window.__managementWorkspace],['safety',window.__safetyWorkspace]]){
    if(typeof workspace?.open!=='function')throw new Error(name+' shared workspace instance is unavailable');
    try{await workspace.open();outcomes.push({name,resolved:true});}catch(error){outcomes.push({name,resolved:false,error:String(error)});}
   }
   return outcomes;
  });
  await frames();const afterDirectOpen=await inspect();validate(afterDirectOpen);sameCamera(beforeDirectOpen,await cameraState());
  const routes=[];
  for(const query of ['?screen=safety','?screen=management','?screen=safety&interface=legacy','?screen=management&interface=legacy']){
   await page.goto(base+'/'+query,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__managementWorkspace?.ui?.getSnapshot()?.projectId);await frames();
   const state=await inspect();validate(state);assert(await page.locator('.app-header').isVisible());await reachable(page.locator('#returnScenePresentation'),'Normal workbench after removed deep link',{scroll:false});
   routes.push({query,url:page.url(),...state});
  }
  await shot('workbench-removed-deep-link-fallback');return{initial,directOpen,afterDirectOpen,routes};
 });
 await check('display deep link and read-only business boundary',async()=>{
  await page.goto(base+'/?screen=display',{waitUntil:'domcontentloaded'});await page.locator('.scene-presentation').waitFor({state:'visible'});
  assert.equal(await page.locator('.scene-presentation').count(),1);assert.deepEqual(report.businessWrites,[],'Presentation sent business mutations');
  await page.locator('.sp-header [data-sp-action="workbench"]').click();assert(await page.locator('.app-header').isVisible());return{deepLinkOpened:true,businessWrites:0,viewPreferenceWrites:report.viewPreferenceWrites.length};
 });
 await check('real main opens display and uses ready catalogue before delayed startup completion',async()=>{
  await page.goto(base+'/tools/fixtures/scene-presentation-startup.html?screen=display',{waitUntil:'domcontentloaded'});
  try{
   await page.waitForFunction(()=>window.spStartupFixture?.startCalls===1);
   await page.locator('.scene-presentation').waitFor({state:'visible'});
   assert.equal(await page.evaluate(()=>spStartupFixture.returnedSettled),false,'Deep link waited for complete startup');
   await page.waitForFunction(()=>spStartupFixture.catalogueReady&&spStartupFixture.originalSettled);
   assert(await page.evaluate(()=>!!window.__managementWorkspace?.ui?.getSnapshot()?.projectId),'Project permissions and saved scene modules must initialize before the held startup completion is released');
   await page.waitForFunction(()=>document.querySelector('.sp-donut-hole > strong')?.textContent==='0');
   const held=await page.evaluate(()=>{const p=spStartupFixture;return{startCalls:p.startCalls,catalogueReady:p.catalogueReady,catalogueUnchanged:p.catalogueUnchanged(),originalSettled:p.originalSettled,returnedSettled:p.returnedSettled,released:p.released,recordCount:p.library.records.size,originalError:p.originalError,returnedError:p.returnedError,timeline:[...p.timeline]};});
   assert.deepEqual({...held,timeline:undefined},{startCalls:1,catalogueReady:true,catalogueUnchanged:true,originalSettled:true,returnedSettled:false,released:false,recordCount:0,originalError:null,returnedError:null,timeline:undefined});
   await assertSideStats(0,[0,0,0],[0,0,0,0]);
   assert(!(await page.locator('[data-sp-state]').textContent()).includes('正在读取'),'Ready empty catalogue remained in loading state');
   await reachable(page.locator('.sp-header [data-sp-action="workbench"]'),'Return while startup is delayed');
   await shot('presentation-catalogue-ready-before-startup-complete');
   await page.evaluate(()=>spStartupFixture.release());
   await page.waitForFunction(()=>spStartupFixture.returnedSettled&&window.__managementWorkspace?.viewer);
   assert(await page.locator('.scene-presentation').isVisible());await assertSideStats(0,[0,0,0],[0,0,0,0]);
   const resumed=await page.evaluate(()=>{const p=spStartupFixture;return{returnedSettled:p.returnedSettled,sameViewer:window.__managementWorkspace.viewer===p.viewer,sameCanvas:window.__managementWorkspace.viewer.canvas===p.canvas,timeline:[...p.timeline]};});
   assert(resumed.returnedSettled&&resumed.sameViewer&&resumed.sameCanvas);
   await page.locator('.sp-header [data-sp-action="workbench"]').click();await openEntry();assert.equal(await page.locator('.scene-presentation').count(),1);
   return{held,resumed,simulation:'Original SceneLibrary.start and catalogueReady execute normally against the isolated empty catalogue; only the startup promise delivered to main is delayed.'};
  }finally{await page.evaluate(()=>window.spStartupFixture?.release()).catch(()=>{});}
 });
 monitorWrites=false;
 await page.goto(base+'/tools/fixtures/scene-presentation-ui.html',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>!!window.spFixture);await page.setViewportSize({width:1440,height:900});
 await check('synthetic snapshot distinguishes visible hidden and unplaced',async()=>{
  await page.locator('#fixtureOpen').click();await assertSideStats(5,[3,1,1],[0,0,0,1]);
  const categories=await page.locator('.sp-legend-row').evaluateAll(rows=>Object.fromEntries(rows.map(row=>[row.querySelector('span').textContent,row.querySelector('b').textContent])));
  assert.deepEqual(categories,{'工程模型':'3','临建规划':'1','施工机械':'1'});
  assert((await page.locator('[data-sp-object="escaped"]').textContent()).includes('<img src=x onerror=alert(1)>'));assert.equal(await page.locator('.scene-presentation img').count(),0,'Object text must not become markup');
  assert(await page.locator('[data-sp-object="model-hidden"]').isDisabled());assert(await page.locator('[data-sp-object="machine-unplaced"]').isDisabled());assert((await page.locator('[data-sp-object="machine-unplaced"]').textContent()).includes('未布置'));
  await page.locator('[data-sp-object="model-visible"]').click();assert(await page.evaluate(()=>spFixture.events.some(e=>e[0]==='locate'&&e[1]==='model-visible')));
  await shot('presentation-synthetic-data');return{total:5,visible:3,hidden:1,unplaced:1,escapedText:true};
 });
 await check('many real category names retain first and last visible rows',async()=>{
  try{
   await page.evaluate(()=>{const names=['工程模型','施工机械','临建规划','标绘对象','CAD 图纸','实景模型','GIS 数据','地表编辑','防护人员','防护责任区','人员工作区','铁路安全限界','机械倾覆范围','机械工作范围'];spFixture.update({projectName:'虚构多分类验证项目',items:names.map((category,i)=>({id:'category-fixture-'+i,name:'虚构对象 '+i,category,visible:true})),overrides:{}});});
   const list=page.locator('[data-sp-visibility]'),rows=list.locator('.sp-visibility-row');assert.equal(await rows.count(),14);
   await list.evaluate(el=>{el.scrollTop=0;});await frames();
   const first=await reachable(rows.first(),'First category row at scroll start',{scroll:false});
   const origin=await list.evaluate(el=>({scrollTop:el.scrollTop,clientHeight:el.clientHeight,scrollHeight:el.scrollHeight,top:el.getBoundingClientRect().top}));
   assert(origin.scrollTop===0&&first.rect.top>=origin.top,'First category is cut off at scroll origin');
   await rows.last().evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest'}));await frames();const last=await reachable(rows.last(),'Last category row',{scroll:false});
   await shot('presentation-many-categories');return{rows:14,origin,first,last};
  }finally{await page.evaluate(()=>spFixture.reset());}
 });
 await check('pipeline overview filters and locates saved pipelines without changing visibility or leaving presentation',async()=>{
  try{
   await page.evaluate(()=>{
    spFixture.reset();const original=spFixture.presentation.snapshot;
    const pipelines=[
     {id:'pipeline:visible',name:'虚构给水管线',category:'地下管线',visible:true,locate:()=>spFixture.events.push(['locate','pipeline:visible'])},
     {id:'pipeline:hidden',name:'虚构隐藏管线',category:'地下管线',visible:false,locate:()=>spFixture.events.push(['locate','pipeline:hidden'])},
     {id:'pipeline:loading',name:'虚构恢复中管线',category:'地下管线',visible:true,visibilityAvailable:false,detail:'正在载入管线…',locate:()=>spFixture.events.push(['locate','pipeline:loading'])},
    ];
    spFixture.update({items:[...original.items,...pipelines]});
   });
   await assertSideStats(8,[4,2,2],[0,0,0,1],3);
   const before=await page.evaluate(()=>spFixture.events.length);
   await page.locator('[data-sp-category="地下管线"]').click();
   assert(await page.locator('.scene-presentation').isVisible());assert.equal(await page.locator('.sp-search input').inputValue(),'地下管线');
   assert.equal(await page.locator('[data-sp-object]').count(),3);assert(await page.locator('[data-sp-object="pipeline:hidden"]').isDisabled());
   assert(await page.locator('[data-sp-object="pipeline:loading"]').isDisabled());assert.match(await page.locator('[data-sp-object="pipeline:loading"]').getAttribute('title'),/正在载入管线/);
   await page.locator('[data-sp-object="pipeline:visible"]').click();
   await page.waitForFunction(()=>spFixture.events.some(event=>event[0]==='locate'&&event[1]==='pipeline:visible'));
   assert.deepEqual(await page.evaluate(start=>spFixture.events.slice(start),before),[['locate','pipeline:visible']]);
   const states=await page.evaluate(()=>spFixture.presentation.snapshot.items.filter(item=>item.category==='地下管线').map(item=>({id:item.id,visible:item.visible,available:item.visibilityAvailable!==false})));
   assert.deepEqual(states,[{id:'pipeline:visible',visible:true,available:true},{id:'pipeline:hidden',visible:false,available:true},{id:'pipeline:loading',visible:true,available:false}]);
   await shot('presentation-pipeline-overview');return{pipelines:3,filtered:true,locateOnly:true,visibilityUnchanged:true};
  }finally{await page.locator('.sp-search input').fill('');await page.evaluate(()=>spFixture.reset());}
 });
 await check('snapshot updates search locate failures and loading states',async()=>{
  const search=page.locator('.sp-search input');await search.fill('虚构模型 A');assert.equal(await page.locator('[data-sp-object]').count(),1);
  await page.evaluate(()=>spFixture.update({overrides:{'model-visible':false,'model-hidden':true}}));assert(await page.locator('[data-sp-object="model-visible"]').isDisabled());assert.equal(await search.inputValue(),'虚构模型 A');
  await search.fill('missing-object');assert((await page.locator('[data-sp-objects]').textContent()).includes('没有匹配'));
  await search.fill('');await page.evaluate(()=>{spFixture.reset();spFixture.failLocate();});await page.locator('[data-sp-object="model-visible"]').click();await page.waitForFunction(()=>spFixture.events.some(e=>e[0]==='error'&&e[1].includes('虚构定位失败')));
  assert.equal(await page.locator('[data-sp-object="model-visible"]').getAttribute('aria-busy'),null);
  await page.evaluate(()=>spFixture.update({ready:false}));await assertSideStats('—',['—','—','—'],['—','—','—','—']);
  await page.evaluate(()=>spFixture.update({ready:true,items:[],error:'隔离读取失败'}));await assertSideStats(0,[0,0,0],[0,0,0,0]);assert.equal(await page.locator('[data-sp-state]').textContent(),'隔离读取失败');return{updates:true,searchPreserved:true,errorSurfaced:true,noInventedLoadingCounts:true};
 });
 await check('particle animation paints within its frame budget and pause control remains local',async()=>{
  await page.evaluate(()=>spFixture.reset());await page.emulateMedia({reducedMotion:'no-preference'});await waitForEffects(true);
  const before=await effectsState(),start=Date.now();await page.waitForTimeout(1100);const after=await effectsState(),elapsed=Date.now()-start;
  assert(after.frames>before.frames&&after.draws>before.draws&&after.clears>before.clears,'Active particles did not paint');
  assert(after.frames-before.frames<=Math.ceil(elapsed*24/1000)+2,'Particle loop exceeded the 24 FPS budget');
  assert.equal(after.pendingFrames,1,'Expected exactly one active particle loop');
  const canvas=await canvasBudget();assertCanvasBudget(canvas);
  await page.locator('[data-sp-effects]').click();const paused=await assertEffectsStopped('User pause');assert(paused.paused);assert.equal(await page.locator('[data-sp-effects]').getAttribute('aria-pressed'),'false');
  await page.locator('[data-sp-effects]').click();await waitForEffects(true);assert.equal((await effectsState()).paused,false);
  return{elapsed,paintedFrames:after.frames-before.frames,canvas,paused};
 });
 await check('reduced motion keeps a static particle surface and resumes without duplicate loops',async()=>{
  await page.emulateMedia({reducedMotion:'reduce'});const reduced=await assertEffectsStopped('Reduced motion');assert(reduced.reduced);
  assert(await page.locator('canvas.sp-atmosphere').isVisible(),'Reduced motion removed the static visual surface');
  await reachable(page.locator('[data-sp-effects]'),'Reduced-motion particle control');await shot('presentation-particles-reduced-motion');
  await page.emulateMedia({reducedMotion:'no-preference'});await waitForEffects(true);
  await page.evaluate(()=>{spFixture.presentation.open();spFixture.presentation.open();});await page.waitForTimeout(120);
  const resumed=await effectsState();assert.equal(resumed.pendingFrames,1);assert.equal(resumed.reduced,false);return{reduced,resumed};
 });
 await check('hidden-page lifecycle stops particles and clock, then resumes the same canvas',async()=>{
  await page.evaluate(()=>{window.__fixtureParticleCanvas=document.querySelector('canvas.sp-atmosphere');spFixture.animationProbe.setDocumentHidden(true);});
  try{
   const hidden=await assertEffectsStopped('Hidden document');assert.equal(await page.evaluate(()=>spFixture.intervals.size),0);
   await page.evaluate(()=>spFixture.animationProbe.setDocumentHidden(false));await waitForEffects(true);await page.waitForTimeout(120);
   const resumed=await effectsState();assert.equal(resumed.pendingFrames,1);assert.equal(await page.evaluate(()=>spFixture.intervals.size),1);
   assert(await page.evaluate(()=>window.__fixtureParticleCanvas===document.querySelector('canvas.sp-atmosphere')));return{hidden,resumed,visibility:'Synthetic document.hidden and visibilityState override dispatches the real visibilitychange lifecycle.'};
  }finally{await page.evaluate(()=>{spFixture.animationProbe.setDocumentHidden(null);delete window.__fixtureParticleCanvas;});}
 });
 await check('particle resize honors high-DPR and oversized display budgets',async()=>{
  const highDpr=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:3});
  try{
   const probe=await highDpr.newPage();probe.setDefaultTimeout(10000);
   probe.on('pageerror',error=>report.pageErrors.push({phase:'high-DPR particle fixture',message:error.message}));
   probe.on('response',response=>{if(response.status()>=400)report.httpErrors.push({phase:'high-DPR particle fixture',status:response.status(),url:response.url()});});
   await probe.goto(base+'/tools/fixtures/scene-presentation-ui.html',{waitUntil:'domcontentloaded'});await probe.waitForFunction(()=>!!window.spFixture);await probe.locator('#fixtureOpen').click();await waitForEffects(true,probe);
   const dense=await canvasBudget(probe);assertCanvasBudget(dense);assert.equal(dense.devicePixelRatio,3);
   await probe.setViewportSize({width:4600,height:1200});
   await probe.waitForFunction(()=>document.querySelector('canvas.sp-atmosphere').getBoundingClientRect().width>4096,undefined,{polling:50});await waitForCanvasResize(probe);
   const oversized=await canvasBudget(probe);assertCanvasBudget(oversized);
   await probe.setViewportSize({width:390,height:844});await waitForCanvasResize(probe);const mobile=await canvasBudget(probe);assertCanvasBudget(mobile);
   assert.equal(await probe.locator('canvas.sp-atmosphere').count(),1);return{dense,oversized,mobile};
  }finally{await highDpr.close();}
 });
 await check('close stops clock, veto retains focus, and dispose is idempotent',async()=>{
  assert.equal(await page.evaluate(()=>spFixture.intervals.size),1);await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>spFixture.intervals.size),0);assert(await page.locator('#fixtureOpen').evaluate(el=>el===document.activeElement));
  const closed=await assertEffectsStopped('Closed presentation');
  await page.evaluate(()=>spFixture.setAllowed(false));await page.locator('#fixtureOpen').click();assert(await page.locator('.scene-presentation').isHidden());assert.equal(await page.evaluate(()=>spFixture.intervals.size),0);
  await page.evaluate(()=>{spFixture.setAllowed(true);spFixture.reset();});await page.locator('#fixtureOpen').click();await page.evaluate(()=>spFixture.presentation.open());assert.equal(await page.evaluate(()=>spFixture.intervals.size),1);
  const disposed=await page.evaluate(()=>{const f=spFixture;f.presentation.dispose();f.presentation.dispose();return{intervals:f.intervals.size,reopen:f.presentation.open(),roots:document.querySelectorAll('.scene-presentation').length,bodyClass:document.body.classList.contains('scene-presentation-open')};});
  assert.deepEqual(disposed,{intervals:0,reopen:false,roots:0,bodyClass:false});
  const released=await effectsState();assert.equal(released.pendingFrames,0);assert.equal(released.running,false);
  assert.deepEqual(released.externalListeners.filter(item=>['resize','visibilitychange','change','keydown'].includes(item.type)),[],'Presentation retained an external lifecycle listener');
  return{...disposed,closed,released};
 });
 await check('no uncaught errors or failed application resources',async()=>{assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.httpErrors,[]);assert.deepEqual(report.businessWrites,[]);return{pageErrors:0,httpErrors:0,businessWrites:0,viewPreferenceWrites:report.viewPreferenceWrites.length};});
}catch(e){report.failure=String(e.stack||e);console.error(e);await shot('unexpected-failure').catch(()=>{});}
finally{report.finishedAt=new Date().toISOString();report.passed=report.checks.filter(c=>c.status==='passed').length;report.failed=report.checks.filter(c=>c.status==='failed').length;report.result=report.failure||report.failed?'failed':'passed';await save();await context?.close();await browser?.close();console.log(JSON.stringify({result:report.result,passed:report.passed,failed:report.failed,report:join(output,'scene-presentation-report.json')}));if(report.result!=='passed')process.exitCode=1;}
