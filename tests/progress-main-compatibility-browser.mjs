/** Current main-page integration; isolated data, only a minimal A001 model uploaded for acceptance. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir,mkdtemp,readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve,join } from 'node:path';
import { createServer,loadConfigFromFile } from 'vite';

const root=process.cwd(),out=resolve(process.env.PROGRESS_MAIN_COMPAT_OUT||'output/progress-hologram-gates1-5/legacy-browser/main');
await mkdir(out,{recursive:true}); const data=await mkdtemp(join(out,'synthetic-data-'));
for(const key of ['CESIUM_DATA_DIR','CESIUM_MANAGEMENT_DATA_DIR','CESIUM_SAFETY_DATA_DIR'])process.env[key]=data;
const assets=process.env.CESIUM_ENGINEERING_ASSETS_DIR;assert(assets,'Original engineering package must be configured read-only');
const index=JSON.parse(await readFile(join(assets,'structure-library/index.json'),'utf8'));
const unitFile=join(assets,index.A001.path,'model.glb'),originalHash=createHash('sha256').update(await readFile(unitFile)).digest('hex');
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const report={startedAt:new Date().toISOString(),passed:false,source:'current root main.ts',isolatedData:data,productionDataTouched:false,originalAssetsReadOnly:true,checks:[],pageErrors:[],consoleErrors:[],screenshots:[]};
let server,browser,page,origin,modelId,planId;
const check=async(name,fn)=>{console.log('RUN',name);const c={name,passed:false};report.checks.push(c);c.evidence=await fn();c.passed=true;console.log('PASS',name);};
const shot=async(name)=>{await page.screenshot({path:join(out,name+'.png')});report.screenshots.push(name+'.png');};
const idle=()=>page.waitForFunction(()=>!document.querySelector('#constructionProgressPanel')?.getAttribute('aria-busy')?.includes('true'));
async function tab(name){await page.locator('[data-dock="editor"]').click();const button=page.locator('.tab[data-tab="'+name+'"]');const toggle=page.locator('.function-centers-toggle');if(await toggle.isVisible()&&await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();if(!await button.isVisible())await button.locator('xpath=ancestor::details').first().locator(':scope > summary').click();await button.click();}
async function expand(selector){await page.locator(selector).evaluate(el=>{let node=el;while(node){if(node instanceof HTMLDetailsElement)node.open=true;node=node.parentElement;}});}
async function input(selector,value){await expand(selector);await page.locator(selector).fill(String(value));await page.locator(selector).dispatchEvent('change');}
async function request(path){const response=await fetch(origin+path);assert.equal(response.status,200);return response.json();}
async function plans(){return page.evaluate(async()=>{const db=await new Promise((ok,fail)=>{const r=indexedDB.open('cesium-temporary-works-v1');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});try{return await new Promise((ok,fail)=>{const r=db.transaction('plans').objectStore('plans').getAll();r.onsuccess=()=>ok(r.result.map(x=>x.plan));r.onerror=()=>fail(r.error);});}finally{db.close();}});}
async function wallVisible(show){await page.waitForFunction(({id,show})=>{const v=window.__managementWorkspace.viewer;for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);if(p.id==='temporary-works:'+id&&p.ready&&p.show===show)return true;}return false;},{id:planId,show},{timeout:90000});}
try{
 const loaded=await loadConfigFromFile({command:'serve',mode:'development'},resolve('vite.config.ts'),root,undefined,undefined,'runner');assert(loaded);
 server=await createServer({...loaded.config,configFile:false,cacheDir:'.vite/progress-main-compatibility',server:{host:'127.0.0.1',port:5305,strictPort:true,hmr:false,watch:null},plugins:[{name:'main-compatibility-cache',enforce:'pre',configureServer(s){s.middlewares.use((req,res,next)=>{if(req.url?.startsWith('/node_modules/.vite/deps/'))req.url='/.vite/progress-main-compatibility/deps/'+req.url.slice('/node_modules/.vite/deps/'.length);next();});}},...loaded.config.plugins]});
 await server.listen();origin='http://127.0.0.1:'+server.httpServer.address().port;assert(![5173,5289].includes(server.httpServer.address().port));report.origin=origin;
 browser=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--use-gl=angle','--use-angle=d3d11','--no-first-run','--disable-background-networking','--autoplay-policy=no-user-gesture-required']});
 const context=await browser.newContext({viewport:{width:1600,height:1150},deviceScaleFactor:1});page=await context.newPage();page.setDefaultTimeout(45000);
 await context.route('**/__basemap/**',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')}));
 page.on('pageerror',e=>report.pageErrors.push(String(e.stack||e)));page.on('console',m=>{if(m.type()==='error')report.consoleErrors.push(m.text());});page.on('dialog',d=>d.accept());
 await page.goto(origin,{waitUntil:'domcontentloaded',timeout:90000});await page.waitForFunction(()=>window.__managementWorkspace?.ui?.getSnapshot()?.projectId&&window.__constructionProgress&&window.__engineeringHologram);
 await page.locator('#basemap').selectOption('none');
 report.renderer=await page.evaluate(()=>{const gl=window.__managementWorkspace.viewer.scene.context._gl,e=gl.getExtension('WEBGL_debug_renderer_info');return e?gl.getParameter(e.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);});assert.doesNotMatch(report.renderer,/swiftshader|llvmpipe|software/i);
 await check('new main entries execute their unbound states without initializing business data',async()=>{
  await page.locator('#openConstructionProgress').click();await page.locator('#constructionProgressPanel').waitFor({state:'visible'});assert.equal(await page.locator('[data-cp-action="set-completed"]').isEnabled(),false);
  await page.locator('[data-cp-action="close"]').click();await page.locator('#openEngineeringHologram').click();await page.locator('[data-hologram-panel]').waitFor({state:'visible'});await page.locator('[data-eh-action="close"]').click();
  const response=await request('/__management/engineering-progress/scopes');assert.equal(response.initialized,false);return{available:response.available,initialized:response.initialized};
 });
 await check('existing model importer persists the minimal actual A001 and component controls operate',async()=>{
  await tab('models');await page.locator('#modelFile').setInputFiles({name:'A001-compatibility.glb',mimeType:'model/gltf-binary',buffer:await readFile(unitFile)});await expand('#modelPlacement');await page.locator('#modelPlacement').selectOption('customGeo');await input('#modelHeight',10);await page.locator('#loadModel').click();
  await page.waitForFunction(()=>document.querySelector('#modelLoadStatus')?.textContent?.includes('已放置并保存'),null,{timeout:120000});
  modelId=(await request('/__library/records')).records.find(x=>x.name==='A001-compatibility.glb').id;
  await page.locator('#openEngineeringComponents').click();await page.locator('[data-ec="instance"]').selectOption(modelId);await page.locator('[data-ec-action="connect"]').click();
  await page.waitForFunction(id=>window.__engineeringComponents.businessBinding?.instance.id===id,modelId,{timeout:180000});
  await page.locator('[data-ec="scope"]').selectOption('A001');await page.locator('[data-ec="search"]').fill('A001_cap_01');
  const row=page.locator('[data-component-id="A001_cap_01"]');await row.locator('[data-ec-action="select"]').click();await page.locator('[data-ec-action="locate"]').click();
  const visible=row.locator('input[data-ec-state="visible"]');await visible.uncheck();assert.equal(await page.evaluate(()=>window.__engineeringComponents.businessBinding.instance.model.getNode('A001_cap_01').show),false);await visible.check();
  await page.locator('[data-ec-action="close"]').click();return{libraryRecordId:modelId,originalModelSha256:originalHash,selected:'A001_cap_01',visibilityRestored:true};
 });
 await check('main construction entry registers and writes while preserving existing component flags',async()=>{
  await page.locator('#openConstructionProgress').click();await idle();await page.locator('[data-cp-action="register"]').click();await page.waitForFunction(()=>window.__constructionProgress.currentState?.scope);await idle();
  await page.locator('[data-cp-action="set-inProgress"]').click();await idle();assert.equal(await page.evaluate(()=>window.__constructionProgress.currentState.components.find(c=>c.componentId==='A001_cap_01').status),'inProgress');
  await page.locator('[data-cp="effect"]').check();await page.waitForFunction(()=>window.__constructionProgress.renderStats.length===1);
  assert.equal(await page.evaluate(()=>window.__engineeringComponents.businessBinding.instance.model.getNode('A001_cap_01').show),true);
  await shot('main-progress');await page.locator('[data-cp-action="close"]').click();await page.waitForFunction(()=>window.__constructionProgress.renderStats.length===0);return{memberCount:25258,changedId:'A001_cap_01',effectsReleased:true};
 });
 await check('temporary works generates and persists an actual wall then hides restores and survives navigation',async()=>{
  await tab('temporary-works');await page.locator('#tw-kind').selectOption('camp');await page.locator('#tw-glb-resource').selectOption('wall');
  await expand('#tw-elevation-mode');await page.locator('#tw-elevation-mode').selectOption('manual');
  for(const [key,value]of Object.entries({name:'Gate5 isolated wall','glb-lon':121,'glb-lat':31,'glb-elevation':10,'glb-heading':0,'glb-length':12}))await input('#tw-'+key,value);
  await page.locator('#tw-place-facility').click();await page.waitForFunction(()=>!document.querySelector('#tw-save')?.disabled||document.querySelector('#tw-status')?.hasAttribute('data-error'),null,{timeout:120000});assert.equal(await page.locator('#tw-save').isEnabled(),true,await page.locator('#tw-status').innerText());await page.locator('#tw-save').click();
  await page.waitForFunction(()=>document.querySelector('#tw-plans')?.textContent?.includes('Gate5 isolated wall')&&document.querySelector('#tw-save')?.disabled);
  const saved=(await plans()).find(p=>p.name==='Gate5 isolated wall');assert.equal(saved.glb.resourceId,'wall');planId=saved.id;await wallVisible(true);
  const row=page.locator('[data-plan-id="'+planId+'"]');await expand('#tw-plans');await row.locator('[data-tw-action="hide"]').click();await wallVisible(false);await row.locator('[data-tw-action="hide"]').click();await wallVisible(true);
  await shot('temporary-wall');await page.locator('#tw-close').click();await page.locator('#openConstructionProgress').click();await idle();assert.equal((await plans()).find(p=>p.id===planId).glb.placement.dimensions.length,12);await wallVisible(true);await page.locator('[data-cp-action="close"]').click();return{planId,originalResource:'wall',saved:true,navigationRetainsObject:true};
 });
 await check('legacy machinery and rail authoring open after new module use and share one viewer',async()=>{
  await tab('machinery');await page.locator('.machinery-panel').waitFor({state:'visible'});await page.locator('.machinery-panel [data-action="create"]').click();await page.waitForFunction(()=>window.__managementWorkspace.machinery.asset&&!window.__managementWorkspace.machinery.loading);
  const classes=await page.locator('.machinery-panel [data-role="construction-class"] option').evaluateAll(nodes=>nodes.map(n=>n.value));assert(classes.includes('B+window'));await page.locator('.machinery-panel [data-action="cancel"]').click();
  await tab('rail-safety');await page.locator('.rail-safety-panel').waitFor({state:'visible'});await page.locator('.rail-safety-panel [data-action="tab-limit"]').click();await page.locator('.rail-safety-panel [data-action="section-configuration"]').click();await page.locator('.rail-safety-panel [data-action="new"]').click();await page.locator('.rail-safety-panel [data-action="cancel"]').click();
  await tab('models');await wallVisible(true);assert.equal(await page.locator('#cesiumContainer canvas').count(),1);assert.equal(await page.evaluate(()=>window.__managementWorkspace.viewer.scene.screenSpaceCameraController.enableInputs),true);return{classes,singleViewer:true,cameraRestored:true};
 });
 await check('reload restores old wall and new progress independently',async()=>{
  const before=(await plans()).find(p=>p.id===planId).glb;await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__managementWorkspace?.ui?.getSnapshot()?.projectId);await wallVisible(true);assert.deepEqual((await plans()).find(p=>p.id===planId).glb,before);
  const scopes=await request('/__management/engineering-progress/scopes');assert.equal(scopes.bindings.find(b=>b.libraryRecordId===modelId).scopeId,scopes.scopes[0].scopeId);const state=await request('/__management/engineering-progress/state?scopeId='+scopes.scopes[0].scopeId);assert.equal(state.components.find(c=>c.componentId==='A001_cap_01').status,'inProgress');return{scopeId:state.scope.scopeId,progressRestored:true,wallRestored:true};
 });
 assert.equal(createHash('sha256').update(await readFile(unitFile)).digest('hex'),originalHash);assert.deepEqual(report.pageErrors,[]);report.passed=true;
}catch(error){report.error=String(error.stack||error);console.error(report.error);if(page){await shot('failure').catch(()=>{});report.visibleText=(await page.locator('body').innerText().catch(()=>'' )).slice(-9000);}process.exitCode=1;}
finally{await browser?.close();await server?.close();report.finishedAt=new Date().toISOString();await writeFile(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:report.passed,checks:report.checks.length,out,error:report.error}));}
