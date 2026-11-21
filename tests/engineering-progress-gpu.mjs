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
const root=resolve('.'),output=resolve(process.env.ENGINEERING_PROGRESS_OUT||'output/engineering-progress-gpu'),assetRoot=process.env.ENGINEERING_REAL_ASSETS;
const production=process.env.ENGINEERING_PROGRESS_PRODUCTION==='1',fixtureEntry='tools/fixtures/engineering-progress-real.html';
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
const report={adapterSourceSha256,mode:production?'production':'development',fixtureEntry,build:null,startedAt:new Date().toISOString(),passed:false,checks:[],pageErrors:[],consoleErrors:[],requests:[],gpu:undefined};
let server,browser,page;
const assessPerformanceBudget=(result,unit)=>{
 assert.equal(result.protocol?.version,2);assert.equal(result.protocol.realTimeShadowsEnabled,false);assert.equal(result.protocol.independentEngineeringOcclusion,true);assert.equal(result.protocol.budgetGlHooks,false);assert.equal(result.protocol.diagnosticsAfterBudget,true);
 for(const row of result.runs){assert.equal(row.glMethodsUnmodified,true);assert.equal(row.samples.length,result.protocol.sampleCount);assert.ok(row.samples.every(sample=>Number.isFinite(sample.milliseconds)&&sample.milliseconds>=0&&sample.drawCalls===null&&sample.programSwitches===null&&sample.uniformCalls===null));if(row.mode==='native-after-dispose'){assert.equal(row.nativeUpdateRestored,true);assert.equal(row.progress.disposed,true);}if(row.mode==='disabled')assert.equal(row.nativeUpdateRestored,true,'Disabled effects must retain the exact native update');}
 const expectedDrawCalls=result.protocol.physicalCount*2+6;for(const diagnostic of result.diagnostics){assert.equal(diagnostic.samples.length,10);assert.ok(diagnostic.samples.every(sample=>sample.drawCalls===expectedDrawCalls),'GL diagnostic must retain every real component draw');}
 const metrics={};for(const mode of ['disabled','mixed','all-flow','native-after-dispose']){const samples=result.runs.filter(row=>row.mode===mode).flatMap(row=>row.samples.map(sample=>sample.milliseconds)).sort((a,b)=>a-b);assert.ok(samples.length>0&&samples.every(Number.isFinite),'A complete finite fixed performance sequence is required');metrics[mode]={samples:samples.length,median:samples[Math.floor(samples.length*.5)],p95:samples[Math.floor(samples.length*.95)]};}
 const native=metrics['native-after-dispose'],disabled=metrics.disabled,mixed=metrics.mixed;
 const checks=[{name:'disabled median <= native + 10%',passed:disabled.median<=native.median*1.10},{name:'disabled P95 <= native + 10%',passed:disabled.p95<=native.p95*1.10}];
 if(unit==='FULL')checks.push({name:'FULL mixed median <= 400 ms',passed:mixed.median<=400},{name:'FULL mixed median <= native + 20%',passed:mixed.median<=native.median*1.20},{name:'FULL mixed P95 <= native + 20%',passed:mixed.p95<=native.p95*1.20});
 else checks.push({name:'unit mixed P95 <= 33.3 ms',passed:mixed.p95<=33.3},{name:'unit mixed P95 increment <= 5 ms',passed:mixed.p95-native.p95<=5});
 result.metrics=metrics;result.budgetChecks=checks;result.budgetPassed=checks.every(check=>check.passed);(report.performanceBudgets??=[]).push({unit,metrics,checks,passed:result.budgetPassed});return result;
};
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
  const dev=await createServer({root,configFile:false,publicDir:false,optimizeDeps:{entries:[fixtureEntry]},cacheDir:resolve(root,'.vite/engineering-progress-gpu'),server:{host:'127.0.0.1',port:fixturePort,strictPort:true,watch:null,fs:{allow:[root,resolve(cesium,'../..')]}},plugins:[{name:'engineering-progress-isolated-assets',configureServer(s){s.middlewares.use(async(req,res,next)=>{try{if(!allowReadOnly(req,res))return;if(!await serveReadOnlyAsset(req,res,new URL(req.url,'http://fixture').pathname))next();}catch(e){res.statusCode=500;res.end(String(e));}});}}]});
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

try{
 const fixtureServer=await startFixtureServer();server=fixtureServer.server;const origin=fixtureServer.origin;report.origin=origin;
 browser=await playwright.chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-sandbox','--disable-gpu-sandbox','--enable-webgl','--ignore-gpu-blocklist','--use-angle=d3d11']});page=await browser.newPage({viewport:{width:800,height:600},deviceScaleFactor:1});page.on('request',r=>{if(!['GET','HEAD'].includes(r.method()))report.requests.push({method:r.method(),url:r.url()});});page.on('pageerror',e=>report.pageErrors.push(String(e.stack||e)));page.on('console',m=>{if(m.type()==='error')report.consoleErrors.push(m.text());});
 const check=async(name,fn)=>{console.log('RUN',name);try{const result=await fn(),budgetFailed=result?.budgetPassed===false;const row={name,passed:!budgetFailed,result};if(budgetFailed){row.error='Fixed rendering budget failed: '+result.budgetChecks.filter(check=>!check.passed).map(check=>check.name).join('; ');report.performanceFailed=true;console.error('FAIL',name,row.error);}else console.log('PASS',name);report.checks.push(row);return result;}catch(error){report.checks.push({name,passed:false,error:String(error.stack||error)});throw error;}};
 const verifyResources=r=>{for(const row of r.runs){assert.equal(row.progress.enabled,row.enabled);assert.equal(row.resources.models,1);if(!row.enabled){assert.equal(row.progress.programs,0);assert.equal(row.progress.cachedCommands,0);assert.ok(row.resources.progressPrograms.every(p=>p.references===0),'released progress programs must have zero reference count');}}};
 const orange=p=>p[0]>200&&p[1]>70&&p[1]<170&&p[2]<40;
 for(const [id,asset]of assets){if(process.env.ENGINEERING_UNITS&&!process.env.ENGINEERING_UNITS.split(',').includes(id))continue;
  await page.goto(new URL(`tools/fixtures/engineering-progress-real.html?unit=${id}`,origin).href,{waitUntil:'domcontentloaded',timeout:120000});
  await page.waitForFunction(()=>window.engineeringProgressFixture,{timeout:120000});
  report.gpu??=await page.evaluate(()=>{const gl=document.querySelector('canvas').getContext('webgl2'),ext=gl.getExtension('WEBGL_debug_renderer_info');return{renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),version:gl.getParameter(gl.VERSION)};});assert.doesNotMatch(report.gpu.renderer,/swiftshader|software|llvmpipe/i);
  if(process.env.ENGINEERING_PERF_ONLY==='1'){await check(`${id} fixed performance sequence`,async()=>{const r=assessPerformanceBudget(await page.evaluate(()=>window.engineeringProgressFixture.progressPerformance()),id);await writeFile(join(output,`${id}-performance.json`),JSON.stringify(r,null,2));verifyResources(r);for(const row of r.runs){assert.equal(row.depth.depthReused,true);assert.equal(row.progress.error,undefined);}return r;});await page.evaluate(()=>window.engineeringProgressFixture.disposeProgress());continue;}
  await check(id+' real simultaneously visible completed and flow share a program without changing completed pixels',async()=>{
   const r=await page.evaluate(()=>window.engineeringProgressFixture.sharedCompletedPixels());await writeFile(join(output,id+'-shared-pixels.json'),JSON.stringify(r,null,2));assert.deepEqual(r.errors,[]);
   for(const v of r.variants){const blank=v.variant==='synthetic-MASK-below';if(!blank){assert.ok(v.native.completedPixels>20,'nonempty independent completed ROI');assert.ok(v.native.flowPixels>20,'simultaneously visible flow ROI');}
    for(const row of v.rows){assert.equal(row.rawUniforms.status,{pending:-1,completed:0,inProgress:1}[row.status]);assert.equal(row.rawUniforms.flowStatus,1);assert.equal(row.rawUniforms.globalShared,true);assert.equal(row.rawUniforms.sourceHasProgress,false);assert.deepEqual(row.rawUniforms.global,{x:0,y:row.progress.appearance.pendingOpacity,z:row.progress.appearance.flowIntensity,w:row.progress.appearance.flowWidth});assert.equal(row.nativeSourceUnchanged,true,v.variant+'/'+row.status+' native source');assert.deepEqual(row.errors,[]);assert.equal(row.progress.error,undefined);assert.equal(row.idHash,v.native.idHash);assert.equal(row.depth,v.native.depth);assert.deepEqual(row.independent,v.native.independent);if(row.status==='completed'){assert.ok(row.progress.sharedCompletedCommands>0);assert.equal(row.parameter,0);assert.equal(row.sharedShader,true,v.variant+' same program');assert.equal(row.ownCompleted,true,v.variant+' own completed');assert.equal(row.nativeFields,true,v.variant+' native fields');assert.equal(row.completedHash,v.native.completedHash);if(!blank)assert.notEqual(row.flowHash,v.native.flowHash);}}
    for(const row of [v.scoped,v.allCompleted,v.off]){assert.equal(row.ownCompleted,false);assert.equal(row.progress.sharedCompletedCommands,0);assert.equal(row.completedHash,v.native.completedHash);assert.equal(row.nativeSourceUnchanged,true);assert.equal(row.idHash,v.native.idHash);}assert.equal(v.allCompleted.progress.visualCommands,0);assert.equal(v.allCompleted.colorHash,v.native.colorHash);assert.equal(v.off.colorHash,v.native.colorHash);
   }
   return r;
  });
  let baseline;
  await check(`${id} native material/depth baseline before progress`,async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.state(true,true));assert.equal(r.sourceHash,asset.sha256);assert.equal(r.pick,r.chosen);assert.ok(r.depth<1);baseline=r;return r;});
  await check(`${id} three real material states keep native depth and picking`,async()=>{const rows=[];for(const status of ['pending','inProgress','completed']){const r=await page.evaluate(s=>window.engineeringProgressFixture.progressState(s),status);rows.push({status,...r});assert.equal(r.progress.error,undefined);assert.equal(r.progress.visualCommands>0,status!=='completed');assert.equal(r.pick,r.chosen);assert.equal(r.originalCommandsUnchanged,true);assert.equal(r.customShader,true);assert.equal(r.depthCacheEligible,true);assert.ok(r.depth<1);assert.equal(r.stats.depthReused,true);assert.deepEqual(r.errors,[]);await page.screenshot({path:join(output,`${id}-${status}.png`)});}assert.deepEqual(rows[2].main,baseline.main,'completed keeps native material pixels');assert.notDeepEqual(rows[0].main,rows[2].main,'pending must blend the real background');assert.notDeepEqual(rows[1].main,rows[2].main,'flow remains distinguishable from original material');return rows;});
  await page.screenshot({path:join(output,`${id}-completed-material.png`)});
  await check(`${id} flow animates real pixels and speed zero freezes the band`,async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.flowAnimation());assert.notEqual(r.first,r.moving);assert.equal(r.paused,r.pausedAgain);assert.deepEqual(r.errors,[]);return r;});
  await check(`${id} native ID pass exact pixels survive progress and logarithmic depth toggles`,async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.idChannelLifecycle());for(const row of r.rows){assert.equal(row.idHash,row.nativeHash);assert.equal(row.idChannels.progressInPick,false);if(row.status!=='completed')assert.ok(row.idChannels.pickPrograms>0);assert.equal(row.pick,row.chosen);assert.ok(row.depth<1);assert.equal(row.originalCommandsUnchanged,true);}assert.deepEqual(r.errors,[]);return r;});
  await check(`${id} mixed completed retains exact whole-frame original material pixels`,async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.mixedCompletedCheck());assert.equal(r.original,r.shared);assert.equal(r.state.progress.completedSharedProgram,false);assert.equal(r.state.progress.visualCommands,0);assert.equal(r.state.originalCommandsUnchanged,true);assert.equal(r.state.depthCacheEligible,true);assert.equal(r.state.pick,r.state.chosen);assert.ok(r.state.depth<1);assert.deepEqual(r.errors,[]);return r;});
  await check(`${id} three progress states x four display/occlusion states`,async()=>{const rows=[];for(const status of ['pending','inProgress','completed'])for(const [v,o]of [[true,true],[true,false],[false,true],[false,false]]){const r=await page.evaluate(([s,v,o])=>window.engineeringProgressFixture.progressState(s,v,o),[status,v,o]);rows.push({status,visible:v,occlusion:o,...r});assert.equal(r.pick,v?r.chosen:undefined);assert.equal(r.depth<1,o);assert.equal(orange(r.independent),!o);assert.equal(r.progress.error,undefined);assert.deepEqual(r.errors,[]);}return rows;});
  await check(`${id} disabling exactly restores original pixels and commands`,async()=>{await page.evaluate(()=>window.engineeringProgressFixture.progressState('completed',true,true));const off=await page.evaluate(()=>window.engineeringProgressFixture.progressOff());assert.deepEqual(off.main,baseline.main);assert.equal(off.originalCommandsUnchanged,true);assert.equal(off.stats.depthReused,true);return off;});
  await check(`${id} nested suspension and native appearance command rebuild`,async()=>{await page.evaluate(()=>window.engineeringProgressFixture.progressState('inProgress'));const r=await page.evaluate(()=>window.engineeringProgressFixture.progressLifecycle());assert.equal(r.suspended.progress.enabled,false);assert.equal(r.nested.progress.enabled,false);assert.equal(r.resumed.progress.enabled,true);assert.equal(r.rebuilt.progress.error,undefined);assert.equal(r.restored.progress.error,undefined);assert.ok(r.restored.progress.bindingsRebuilt>1);assert.equal(r.customShaderUnchanged,true);assert.deepEqual(r.restored.errors,[]);return r;});
  await check(`${id} original triangle projection input unchanged by progress`,async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.projectionInvariant());assert.equal(new Set(r.signatures).size,1);assert.equal(new Set(r.projections.map(p=>p.footprints)).size,1);assert.ok(r.projections.every(p=>p.triangleCount>0));assert.deepEqual(r.errors,[]);return r;});
  if(process.env.ENGINEERING_PROGRESS_PERF!=='0')await check(`${id} same camera native/candidate three-run performance`,async()=>{const r=assessPerformanceBudget(await page.evaluate(()=>window.engineeringProgressFixture.progressPerformance()),id);await writeFile(join(output,`${id}-performance.json`),JSON.stringify(r,null,2));verifyResources(r);assert.deepEqual(r.errors,[]);for(const row of r.runs){assert.equal(row.progress.error,undefined);assert.equal(row.depth.depthReused,true);assert.equal(row.depth.depthDraws,0);}return r;});
  if(id!=='FULL')await check(`${id} hologram actual vertices overlay/explode/restore and measured units`,async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.hologramCheck());await writeFile(join(output,`${id}-hologram.json`),JSON.stringify(r,null,2));assert.equal(r.withCopy,r.before+1);assert.equal(r.physicalCount,id==='A001'?6:199);assert.ok(r.overlayError<1e-6);assert.ok(r.restoredError<1e-6);assert.ok(Math.abs(r.explodedDistance-5)<1e-6);assert.ok(Math.abs(r.annotationDistance-5)<1e-6);assert.deepEqual(r.originalMatrix,r.originalAfterExplosion);assert.equal(r.annotations,1);assert.match(r.label,/mm.*模型量测/);assert.ok(r.dimensions.every(d=>d.value>0&&d.method==='source-axis-aabb'));await page.screenshot({path:join(output,`${id}-hologram.png`)});const disposed=await page.evaluate(()=>window.engineeringProgressFixture.hologramDispose());assert.equal(disposed.count,r.before);assert.equal(disposed.destroyed,true);assert.deepEqual(disposed.originalMatrix,r.originalMatrix);assert.deepEqual(disposed.errors,[]);return{...r,disposed};});
  if(id==='A001')await check('Authored MASK cutoff preserves physical depth and native picking through progress alpha',async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.alphaMaskCheck());for(const row of r.rows){assert.equal(row.error,undefined);assert.equal(row.pick,row.alpha>.5?'A001_cap_01':undefined);assert.equal(row.depth<1,row.alpha>.5);assert.equal(orange(row.independent),row.alpha<.5);}assert.deepEqual(r.errors,[]);return r;});
  await check(`${id} disposing only owned resources restores native update`,async()=>{const r=await page.evaluate(()=>window.engineeringProgressFixture.disposeProgress());assert.equal(r.restoredUpdate,true);assert.equal(r.customShader,true);assert.equal(r.stats.programs,0);assert.equal(r.stats.cachedCommands,0);assert.deepEqual(r.errors,[]);assert.equal(createHash('sha256').update(await readFile(asset.path)).digest('hex'),asset.sha256);return r;});
 }
 assert.deepEqual(report.requests,[]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.consoleErrors,[]);report.passed=!report.performanceFailed;if(!report.passed)process.exitCode=1;
}catch(e){report.error=String(e.stack||e);console.error(report.error);process.exitCode=1;}
finally{report.budgetPassed=report.performanceBudgets?.every(item=>item.passed);report.finishedAt=new Date().toISOString();await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();await server?.close();console.log(JSON.stringify({passed:report.passed,checks:report.checks.map(({name,passed})=>({name,passed})),output}));}
