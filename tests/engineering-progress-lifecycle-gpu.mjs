import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, resolve, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, createServer } from 'vite';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
const portProbe=createPortProbe();await new Promise(r=>portProbe.listen(0,'127.0.0.1',r));const fixturePort=portProbe.address().port;await new Promise(r=>portProbe.close(r));
const root=resolve('.'),output=resolve(process.env.ENGINEERING_PROGRESS_OUT||'output/engineering-progress-lifecycle-gpu'),assetRoot=process.env.ENGINEERING_REAL_ASSETS;
const production=process.env.ENGINEERING_PROGRESS_PRODUCTION==='1',fixtureEntry='tools/fixtures/engineering-progress-lifecycle.html';
if(!assetRoot)throw new Error('Set ENGINEERING_REAL_ASSETS to the verified, read-only engineering asset directory.');
await mkdir(output,{recursive:true});const require=createRequire(import.meta.url),cesium=dirname(require.resolve('cesium/package.json'));
const playwrightModule=process.env.PLAYWRIGHT_MODULE?await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href):await import('playwright');
const playwright=playwrightModule.chromium?playwrightModule:playwrightModule.default;
const assets=new Map();for(const [id,path] of [['A001','structure-library/bridge/A001/model.glb'],['TN021','structure-library/tunnel/TN021/model.glb'],...(process.env.ENGINEERING_FULL_LINE==='1'?[['FULL','models/Jiashan.glb']]:[])]){const bytes=await readFile(join(assetRoot,path));assets.set(id,{bytes,path:join(assetRoot,path),sha256:createHash('sha256').update(bytes).digest('hex')});}
const catalogBytes=await readFile(join(assetRoot,'components.json')),indexBytes=await readFile(join(assetRoot,'structure-library/index.json'));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const fingerprint=digest([digest(catalogBytes),digest(await readFile(join(assetRoot,'models/Jiashan.glb'))),digest(indexBytes)].join('\n'));
const structures=new Map(await Promise.all(['A001','TN021'].map(async id=>[id,await readFile(join(assetRoot,'structure-library',id==='A001'?'bridge':'tunnel',id,'structure.json'))])));
const meta=JSON.stringify({catalog:JSON.parse(catalogBytes),index:JSON.parse(indexBytes),fingerprint});
const adapterSourceSha256=digest(await readFile(join(root,'src/engineeringComponents/progressRenderAdapter.ts')));
const report={adapterSourceSha256,mode:production?'production':'development',fixtureEntry,build:null,startedAt:new Date().toISOString(),passed:false,checks:[],pageErrors:[],consoleErrors:[],requests:[],gpu:undefined,sourceAssets:[...assets].map(([id,asset])=>({id,sha256:asset.sha256,bytes:asset.bytes.byteLength})),fixtureSources:[]};
for(const file of [fixtureEntry,'tools/fixtures/engineering-progress-lifecycle.ts','tools/fixtures/engineering-progress-lifecycle-checks.ts','tools/fixtures/engineering-progress-async-texture.ts','tools/fixtures/engineering-progress-shared-appearance.ts','tools/fixtures/engineering-progress-shared-async.ts','tools/fixtures/engineering-progress-shared-camera.ts'])report.fixtureSources.push({file,sha256:digest(await readFile(join(root,file)))});
let server,browser,page;
// This runner never loads the application's server plugins or its production
// dist. Real GLBs, metadata and Cesium worker resources remain read-only mounts.
const contentTypes={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.mjs':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.wasm':'application/wasm','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.gif':'image/gif','.webp':'image/webp','.woff':'font/woff','.woff2':'font/woff2'};
const sendBytes=(req,res,bytes,type)=>{res.setHeader('Content-Type',type);res.setHeader('Content-Length',bytes.byteLength);res.setHeader('Cache-Control','no-store');res.end(req.method==='HEAD'?undefined:bytes);};
const serveReadOnlyAsset=async(req,res,path)=>{
 if(path==='/__engineering_real/meta.json'){sendBytes(req,res,Buffer.from(meta),'application/json');return true;}
 const structure=structures.get(path.match(/^\/__engineering_real\/(A001|TN021)\.structure\.json$/)?.[1]);
 if(structure){sendBytes(req,res,structure,'application/json');return true;}
 const asset=assets.get(path.match(/^\/__engineering_real\/(A001|TN021|FULL)\.glb$/)?.[1]);
 if(asset){sendBytes(req,res,asset.bytes,'model/gltf-binary');return true;}
 if(path.startsWith('/__engineering_cesium/')){
  const base=resolve(cesium,'Build/Cesium'),file=resolve(base,decodeURIComponent(path.slice('/__engineering_cesium/'.length)));
  if(relative(base,file).startsWith('..')||isAbsolute(relative(base,file)))throw Error('Invalid Cesium resource path');
  sendBytes(req,res,await readFile(file),contentTypes[extname(file)]||'application/octet-stream');return true;
 }
 return false;
};
const allowReadOnly=(req,res)=>{if(req.method==='GET'||req.method==='HEAD')return true;res.statusCode=405;res.setHeader('Allow','GET, HEAD');res.end('Read-only fixture');return false;};
const startFixtureServer=async()=>{
 if(!production){
  const dev=await createServer({root,configFile:false,publicDir:false,optimizeDeps:{entries:[fixtureEntry]},cacheDir:resolve(root,'.vite/engineering-progress-lifecycle-gpu'),server:{host:'127.0.0.1',port:fixturePort,strictPort:true,watch:null,fs:{allow:[root,resolve(cesium,'../..')]}},plugins:[{name:'engineering-progress-isolated-assets',configureServer(s){s.middlewares.use(async(req,res,next)=>{try{if(!allowReadOnly(req,res))return;if(!await serveReadOnlyAsset(req,res,new URL(req.url,'http://fixture').pathname))next();}catch(e){res.statusCode=500;res.end(String(e));}});}}]});
  try{await dev.listen();return{server:dev,origin:dev.resolvedUrls.local[0]};}catch(error){await dev.close();throw error;}
 }
 // A fresh directory prevents either Vite's emptyOutDir or a user-supplied
 // report path from touching the application's dist or an earlier release.
 const buildParent=resolve(root,'output');await mkdir(buildParent,{recursive:true});
 const buildDir=await mkdtemp(join(buildParent,'engineering-progress-production-build-'));
 const compiledFiles=new Map();
 const compiled=await build({root,configFile:false,mode:'production',publicDir:false,base:'/',
  define:{CESIUM_BASE_URL:JSON.stringify('/__engineering_cesium/')},
  // vite.config.ts only overrides rollup input, so leave target/minify/css
  // options unset here too: both builds resolve the installed Vite defaults.
  build:{outDir:buildDir,emptyOutDir:false,rollupOptions:{input:resolve(root,fixtureEntry)}},
  plugins:[{name:'engineering-progress-record-production-settings',configResolved(config){report.build={outDir:relative(root,buildDir).replaceAll('\\','/'),mode:config.mode,target:config.build.target,minify:config.build.minify,cssTarget:config.build.cssTarget,cssMinify:config.build.cssMinify,configFile:false,publicDir:false,input:fixtureEntry,artifacts:[]};}}],
 });
 for(const result of Array.isArray(compiled)?compiled:[compiled])for(const entry of result.output){
  const file=resolve(buildDir,entry.fileName);assert.ok(!relative(buildDir,file).startsWith('..'),'Built artifact must remain within the isolated build directory');
  const bytes=await readFile(file);compiledFiles.set('/'+entry.fileName.replaceAll('\\','/'),{bytes,type:contentTypes[extname(file)]||'application/octet-stream'});
  report.build.artifacts.push({file:entry.fileName,bytes:bytes.byteLength,sha256:digest(bytes)});
 }
 assert.ok(compiledFiles.has('/'+fixtureEntry),'Production build must retain the original fixture URL');
 // No source-server fallback: requests can reach only emitted build files and
 // the explicit immutable/read-only asset routes above.
 const http=createHttpServer(async(req,res)=>{try{
  if(!allowReadOnly(req,res))return;
  const path=new URL(req.url,'http://fixture').pathname,compiled=compiledFiles.get(path);
  if(compiled){sendBytes(req,res,compiled.bytes,compiled.type);return;}
  if(await serveReadOnlyAsset(req,res,path))return;
  res.statusCode=404;res.end('Fixture resource not found');
 }catch(error){res.statusCode=500;res.end(String(error));}});
 await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(fixturePort,'127.0.0.1',()=>{http.off('error',reject);resolve();});});
 return{server:{close:()=>new Promise((resolve,reject)=>http.close(error=>error?reject(error):resolve()))},origin:'http://127.0.0.1:'+fixturePort+'/'};
};

try {
 const fixtureServer=await startFixtureServer();server=fixtureServer.server;const origin=fixtureServer.origin;report.origin=origin;
 browser=await playwright.chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--no-sandbox','--disable-gpu-sandbox','--enable-webgl','--ignore-gpu-blocklist','--use-angle=d3d11']});
 page=await browser.newPage({viewport:{width:800,height:600},deviceScaleFactor:1});
 page.on('request',r=>{if(!['GET','HEAD'].includes(r.method()))report.requests.push({method:r.method(),url:r.url()});});
 page.on('pageerror',e=>report.pageErrors.push(String(e.stack||e)));page.on('console',m=>{if(m.type()==='error')report.consoleErrors.push(m.text());});
 // Preserve full observations even when the first assertion exposes a bug.
 // Independent checks continue so clipping cannot hide a shadow failure.
 const check=async(name,produce,validate)=>{console.log('RUN',name);const row={name};report.checks.push(row);try{row.evidence=await produce();await validate(row.evidence);row.passed=true;console.log('PASS',name);}catch(e){row.passed=false;row.error=String(e.stack||e);console.error('FAIL',name,row.error);}};
 const physicalCast=row=>row.casts.map(c=>({cast:c.cast,receive:c.receive,count:c.count,activeCast:c.activeCast.map(({containsProgressSource,...s})=>s)}));
 for(const [id,asset]of assets){
  if(id==='FULL'||(process.env.ENGINEERING_UNITS&&!process.env.ENGINEERING_UNITS.split(',').includes(id)))continue;
  await page.goto(new URL(fixtureEntry+'?unit='+id,origin).href,{waitUntil:'domcontentloaded',timeout:120000});
  await page.waitForFunction(()=>window.engineeringProgressFixture,{timeout:120000});
  report.gpu??=await page.evaluate(()=>{const gl=document.querySelector('canvas').getContext('webgl2'),ext=gl.getExtension('WEBGL_debug_renderer_info');return{renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),version:gl.getParameter(gl.VERSION)};});assert.doesNotMatch(report.gpu.renderer,/swiftshader|software|llvmpipe/i);
  if(!['shadow','async'].includes(process.env.ENGINEERING_LIFECYCLE_ONLY))await check(id+' in-place clipping changes keep progress bindings and visible effect',
   ()=>page.evaluate(()=>window.engineeringProgressFixture.clippingLifecycle()),r=>{
    assert.equal(r.rows.length,6);assert.deepEqual(r.errors,[]);
    for(const row of r.rows){assert.ok(row.before.visualCommands>0,row.name+' valid precondition');assert.equal(row.after.error,undefined);assert.ok(row.after.visualCommands>0,row.name+' progress must not disappear');if(row.expectsRebuild)assert.ok(row.after.bindingsRebuilt>row.before.bindingsRebuilt,row.name+' must rebind rebuilt commands');assert.notEqual(row.effectHash,row.nativeHash,row.name+' flow remains visible');const a=row.effectChannels,b=row.nativeChannels;assert.ok(a.occupied>0);assert.ok(b.occupied>0);assert.equal(a.pick,a.expectedPick);assert.equal(b.pick,b.expectedPick);assert.equal(a.idSha256,b.idSha256);assert.equal(a.detectionSha256,b.detectionSha256);assert.equal(a.depth.sha256,b.depth.sha256);assert.ok(a.depth.occupied>0);assert.equal(a.depth.glError,0);assert.equal(b.depth.glError,0);assert.equal(a.stats.error,undefined);assert.equal(b.stats.error,undefined);}
   });
  if(process.env.ENGINEERING_LIFECYCLE_ONLY!=='async')await check(id+' native shadows retain cast states and actual shadow-map pixels',
   ()=>page.evaluate(()=>window.engineeringProgressFixture.shadowLifecycle({refresh:true})),r=>{
    assert.deepEqual(r.errors,[]);assert.equal(r.rows.length,60);assert.equal(r.refreshCases.length,12);assert.equal(r.sourceBytesUnchanged,true);for(const c of r.refreshCases){assert.equal(c.after.progress.programsCreated,c.before.progress.programsCreated);assert.equal(c.nativeEpoch,c.after.epoch);if(c.kind==='dirtyEpoch')assert.ok(c.after.epoch>c.before.epoch);if(c.kind==='lightDirection')assert.notEqual(c.after.shadow.sha256,c.before.shadow.sha256);}
    for(const row of r.rows){
      const native=r.rows.find(n=>n.variant===row.variant&&n.shadowMode===row.shadowMode&&n.phase===row.phase&&n.status==='native');assert.ok(native);
      assert.equal(row.progress.error,undefined);assert.ok(row.receiver.pixels>0,'A real receiver pixel mask is required');assert.ok(row.casts.length>0,row.variant+' must submit actual source geometry');
      if(row.status==='native')continue;
      assert.equal(row.receiver.maskSha256,native.receiver.maskSha256,'Receiver comparison must select identical pixels');assert.equal(row.receiver.sha256,native.receiver.sha256,row.variant+' '+row.status+' receiver shadow pixels changed');
      assert.deepEqual(physicalCast(row),physicalCast(native),row.variant+' '+row.status+' native physical shadow state changed');
      if(row.shadowMode===1||row.shadowMode===2){assert.equal(native.shadow.available,true,'native shadow map must be available');assert.ok(native.shadow.occupied>0,'native shadow map must contain actual geometry');assert.equal(row.shadow.available,true);assert.equal(row.shadow.glError,0);assert.equal(row.shadow.sha256,native.shadow.sha256,row.variant+' '+row.status+' actual shadow map changed');}
    }
   });
  if(id==='A001'&&process.env.ENGINEERING_LIFECYCLE_ONLY!=='shadow')await check(id+' delayed original PNG refreshes materials and progress without changing original geometry',async()=>{
    const jsonLength=asset.bytes.readUInt32LE(12),document=JSON.parse(asset.bytes.subarray(20,20+jsonLength).toString()),image=document.images[0],view=document.bufferViews[image.bufferView],binaryOffset=28+jsonLength;
    const png=asset.bytes.subarray(binaryOffset+(view.byteOffset||0),binaryOffset+(view.byteOffset||0)+view.byteLength);
    let pending,releaseWait;const requested=new Promise(resolve=>releaseWait=resolve);
    await page.route('**/__engineering_delayed_texture/A001.png',route=>{pending=route;releaseWait();});
    const result={};try{
      result.start=await page.evaluate(()=>window.engineeringProgressFixture.asyncTextureStart());await requested;
      result.before=await page.evaluate(()=>window.engineeringProgressFixture.asyncTextureBefore());
      await pending.fulfill({status:200,contentType:'image/png',body:png});pending=undefined;
      result.after=await page.evaluate(()=>window.engineeringProgressFixture.asyncTextureAfter());
    }finally{if(pending)await pending.abort();result.dispose=await page.evaluate(()=>window.engineeringProgressFixture.asyncTextureDispose());await page.unroute('**/__engineering_delayed_texture/A001.png');}
    return result;
   },r=>{
    assert.equal(r.start.ready,true);assert.equal(r.start.texturesReady,false);assert.equal(r.start.originalBinaryPreserved,true);assert.equal(r.start.matrixUnchanged,true);assert.equal(r.start.hasNormals,false);
    assert.equal(r.after.readyEventCount,1);assert.deepEqual(r.before.errors,[]);assert.deepEqual(r.after.errors,[]);assert.deepEqual(r.dispose.errors,[]);assert.equal(r.dispose.disposed,true);
    assert.ok(r.after.stillEnabled.progress.visualCommands>0);assert.ok(r.after.stillEnabled.progress.bindingsRebuilt>r.after.beforeBindings,'Texture-loaded commands must be rebound while the effect remains enabled');
    assert.notEqual(r.after.beforeNativeHash,r.after.rows[0].hash,'Actual original texture must change the visible pixels');
    for(const [phase,rows] of [['before',r.before.rows],['after',r.after.rows]]){
      const native=rows.find(row=>row.status==='native');for(const row of rows){assert.equal(row.texturesReady,phase==='after');assert.equal(row.progress.error,undefined);assert.deepEqual(row.errors,[]);assert.equal(row.pick,'A001_cap_01');assert.ok(row.depth<1,'Independent physical depth must remain present');assert.equal(row.depth,native.depth);assert.deepEqual(row.independent,native.independent);if(row.status==='completed'||row.status==='native')assert.equal(row.hash,native.hash);else assert.ok(row.progress.visualCommands>0);assert.equal(row.depthCacheEligible,phase==='after');}
    }
   });
  if(process.env.ENGINEERING_LIFECYCLE_ONLY!=='async')await check(id+' shared completed native shadows retain cast states and actual shadow-map pixels',
   ()=>page.evaluate(()=>window.engineeringProgressFixture.shadowLifecycle({refresh:true,shared:true})),r=>{
    assert.deepEqual(r.errors,[]);assert.equal(r.rows.length,72);assert.equal(r.refreshCases.length,18);assert.equal(r.sourceBytesUnchanged,true);for(const c of r.refreshCases){assert.equal(c.after.progress.programsCreated,c.before.progress.programsCreated);assert.equal(c.nativeEpoch,c.after.epoch);if(c.kind==='dirtyEpoch')assert.ok(c.after.epoch>c.before.epoch);if(c.kind==='lightDirection')assert.notEqual(c.after.shadow.sha256,c.before.shadow.sha256);}
    for(const row of r.rows){
      const native=r.rows.find(n=>n.variant===row.variant&&n.shadowMode===row.shadowMode&&n.phase===row.phase&&n.status==='native');assert.ok(native);
      assert.equal(row.progress.error,undefined);assert.ok(row.receiver.pixels>0,'A real receiver pixel mask is required');assert.ok(row.casts.length>0,row.variant+' must submit actual source geometry');
      if(row.status==='native')continue;
      assert.equal(row.receiver.maskSha256,native.receiver.maskSha256,'Receiver comparison must select identical pixels');assert.equal(row.receiver.sha256,native.receiver.sha256,row.variant+' '+row.status+' receiver shadow pixels changed');
      assert.deepEqual(physicalCast(row),physicalCast(native),row.variant+' '+row.status+' native physical shadow state changed');
      if(row.shadowMode===1||row.shadowMode===2){assert.equal(native.shadow.available,true,'native shadow map must be available');assert.ok(native.shadow.occupied>0,'native shadow map must contain actual geometry');assert.equal(row.shadow.available,true);assert.equal(row.shadow.glError,0);assert.equal(row.shadow.sha256,native.shadow.sha256,row.variant+' '+row.status+' actual shadow map changed');}
    }
   });
  await check(id+' shared completed appearance, log depth and clipping lifecycle',()=>page.evaluate(()=>window.engineeringProgressFixture.sharedAppearanceLifecycle()),r=>{
   assert.deepEqual(r.errors,[]);assert.equal(r.originalGeometryAndMatrixUnchanged,true);assert.equal(r.originalColorUnchanged,true);assert.equal(r.variants.length,4);
   for(const v of r.variants){assert.equal(v.binaryUnchanged,true);for(const row of v.rows){for(const [name,passed] of Object.entries(row.checks))assert.equal(passed,true,v.variant+'/'+row.epoch+'/'+name);assert.ok(row.firstMutation.firstFrame.sharedCommands>0);assert.equal(row.firstMutation.firstFrame.nativeFields,true);assert.equal(row.firstMutation.firstFrame.nativeSourceUnchanged,true);if(!row.guaranteedAuthorMaskDiscard){assert.ok(row.native.completedPixels>20,'completed ROI nonempty');assert.ok(row.native.flowPixels>20,'flow ROI nonempty');}for(const x of [row.native,row.shared,row.allCompleted,row.off]){assert.deepEqual(x.errors,[]);assert.equal(x.submission.progress.error,undefined);}}}
  });
  if(id==='A001'&&process.env.ENGINEERING_LIFECYCLE_ONLY!=='shadow')await check(id+' shared completed delayed original PNG refreshes materials and progress without changing original geometry',async()=>{
    const jsonLength=asset.bytes.readUInt32LE(12),document=JSON.parse(asset.bytes.subarray(20,20+jsonLength).toString()),image=document.images[0],view=document.bufferViews[image.bufferView],binaryOffset=28+jsonLength;
    const png=asset.bytes.subarray(binaryOffset+(view.byteOffset||0),binaryOffset+(view.byteOffset||0)+view.byteLength);
    let pending,releaseWait;const requested=new Promise(resolve=>releaseWait=resolve);
    await page.route('**/__engineering_delayed_texture/A001.png',route=>{pending=route;releaseWait();});
    const result={};try{
      result.start=await page.evaluate(()=>window.engineeringProgressFixture.sharedAsyncTextureStart());await requested;
      result.before=await page.evaluate(()=>window.engineeringProgressFixture.sharedAsyncTextureBefore());
      await pending.fulfill({status:200,contentType:'image/png',body:png});pending=undefined;
      result.after=await page.evaluate(()=>window.engineeringProgressFixture.sharedAsyncTextureAfter());
    }finally{if(pending)await pending.abort();result.dispose=await page.evaluate(()=>window.engineeringProgressFixture.sharedAsyncTextureDispose());await page.unroute('**/__engineering_delayed_texture/A001.png');}
    return result;
   },r=>{
    assert.equal(r.start.ready,true);assert.equal(r.start.texturesReady,false);assert.equal(r.start.originalBinaryPreserved,true);assert.equal(r.start.matrixUnchanged,true);assert.equal(r.after.readyEventCount,1);assert.equal(r.dispose.disposed,true);
    for(const phase of [r.before,r.after]){assert.deepEqual(phase.errors,[]);assert.equal(phase.native.completedHash,phase.shared.completedHash);assert.equal(phase.native.idHash,phase.shared.idHash);assert.ok(phase.shared.completedPixels>20);assert.ok(phase.shared.flowPixels>20);assert.ok(phase.shared.progress.sharedCompletedCommands>0);assert.equal(phase.shared.parameter,0);}
    assert.ok(r.after.stillEnabled.progress.bindingsRebuilt>r.after.beforeBindings);assert.notEqual(r.before.native.completedHash,r.after.native.completedHash);assert.deepEqual(r.dispose.errors,[]);
   });
  await page.screenshot({path:join(output,id+'-lifecycle.png')});
  const disposed=await page.evaluate(()=>window.engineeringProgressFixture.disposeProgress());assert.equal(disposed.restoredUpdate,true);assert.equal(disposed.customShader,true);assert.equal(disposed.stats.disposed,true);assert.deepEqual(disposed.errors,[]);
  assert.equal(digest(await readFile(asset.path)),asset.sha256,'Original source GLB remains unchanged');
 }
 assert.deepEqual(report.requests,[]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.consoleErrors,[]);
 report.passed=report.checks.length>0&&report.checks.every(c=>c.passed);if(!report.passed)process.exitCode=1;
}catch(e){report.error=String(e.stack||e);console.error(report.error);process.exitCode=1;}
finally{report.finishedAt=new Date().toISOString();await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();await server?.close();console.log(JSON.stringify({passed:report.passed,checks:report.checks.map(({name,passed})=>({name,passed})),output}));}
