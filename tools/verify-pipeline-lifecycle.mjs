// Production controller/panel in a browser; only async store, GPU and model-reader ports are synthetic.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { createServer } from 'vite';

const out = resolve(process.env.PIPELINE_LIFECYCLE_OUT || 'output/underground-pipelines-20261202/lifecycle');
await mkdir(out,{recursive:true});
const report={classification:'synthetic-browser-controller-lifecycle',startedAt:new Date().toISOString(),checks:[],pageErrors:[],limitations:['GPU rendering and production data are excluded; the production controller, panel and schema are executed with synthetic metadata-only model bounds.']};
const playwright=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || resolve(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
const boundary=resolve('tools/fixtures/pipeline-lifecycle-boundary.js');
const server=await createServer({configFile:false,cacheDir:resolve('.vite/pipeline-lifecycle'),root:process.cwd(),server:{host:'127.0.0.1',port:0,open:false,hmr:false,watch:null},
  plugins:[{name:'pipeline-lifecycle-boundaries',enforce:'pre',resolveId(id,importer){
    if(importer?.replaceAll('\\','/').endsWith('/src/undergroundPipelines/controller.ts') && ['./scene','./collisionClient','./runtimeBounds'].includes(id)) return boundary;
  }}]});
let browser,page;
const check=async(name,run)=>{const started=performance.now();try{await run();report.checks.push({name,status:'passed',milliseconds:performance.now()-started});}catch(error){report.checks.push({name,status:'failed',error:error.stack});throw error;}};
try{
  await server.listen();const base=server.resolvedUrls.local[0];report.base=base;
  browser=await playwright.chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--disable-gpu']});
  page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',e=>report.pageErrors.push(e.message));
  await page.goto(new URL('/tools/fixtures/pipeline-lifecycle-ui.html',base).href,{waitUntil:'domcontentloaded',timeout:60000});
  await page.waitForFunction(()=>window.fixtureReady,{},{timeout:60000});
  await check('presentation restores saved pipelines without opening the editor and publishes each completed object',async()=>{
    const r=await page.evaluate(async()=>{
      await fixture.fresh({open:false});const c=current.controller,ctl=current.control,second=fixture.deferred();
      const plans=[fixture.savedPlan('first'),fixture.savedPlan('second')];current.state.plans=plans;
      ctl.prepare=(plan,key)=>key==='second'?second.promise:Promise.resolve(fixture.syntheticNode(plan,key));
      c.synchronize();await fixture.settle();
      const pending={active:c.active,items:c.getDisplayItems().map(p=>({id:p.id,available:p.available})),published:current.state.changed,nodes:ctl.scene.nodes.size,writes:ctl.writes.length};
      c.setPlanVisible('second',false);second.resolve(fixture.syntheticNode(plans[1],'second'));await fixture.settle();
      const complete={items:c.getDisplayItems().map(p=>({id:p.id,available:p.available,visible:p.visible})),secondVisible:ctl.scene.visible.get('second'),writes:ctl.writes.length};
      c.leave();return{pending,complete,nodesAfterLeave:ctl.scene.nodes.size};
    });
    assert.equal(r.pending.active,false);assert.deepEqual(r.pending.items,[{id:'first',available:true},{id:'second',available:false}]);
    assert.ok(r.pending.published>=3,'Directory should publish the catalogue and completed first pipeline before the second finishes');assert.equal(r.pending.nodes,1);assert.equal(r.pending.writes,0);
    assert.deepEqual(r.complete.items,[{id:'first',available:true,visible:true},{id:'second',available:true,visible:false}]);assert.equal(r.complete.secondVisible,false);assert.equal(r.complete.writes,0);assert.equal(r.nodesAfterLeave,2);
  });
  await check('failed pipeline restoration remains unavailable while other saved pipelines display',async()=>{
    const r=await page.evaluate(async()=>{
      await fixture.fresh({open:false});current.state.plans=[fixture.savedPlan('failed'),fixture.savedPlan('good')];
      current.control.prepare=(plan,key)=>key==='failed'?Promise.reject(new Error('synthetic render failure')):Promise.resolve(fixture.syntheticNode(plan,key));
      current.controller.synchronize();await fixture.settle();return {items:current.controller.getDisplayItems(),nodes:current.control.scene.nodes.size,writes:current.control.writes.length};
    });
    assert.equal(r.items[0].available,false);assert.match(r.items[0].detail,/synthetic render failure/);assert.equal(r.items[1].available,true);assert.equal(r.nodes,1);assert.equal(r.writes,0);
  });
  await check('permission revocation during saved-pipeline restoration discards the late candidate',async()=>{
    const r=await page.evaluate(async()=>{
      await fixture.fresh({open:false});const plan=fixture.savedPlan('late'),gate=fixture.deferred();current.state.plans=[plan];current.control.prepare=()=>gate.promise;
      current.controller.synchronize();await fixture.settle();const pending=current.controller.getDisplayItems()[0].available;
      current.state.context=null;current.controller.synchronize();const candidate=fixture.syntheticNode(plan,'late');gate.resolve(candidate);await fixture.settle();
      return{pending,destroyed:candidate.primitive.destroyed,nodes:current.control.scene.nodes.size,items:current.controller.getDisplayItems().length,writes:current.control.writes.length};
    });
    assert.deepEqual(r,{pending:false,destroyed:true,nodes:0,items:0,writes:0});
  });
  await check('pending initial list blocks editing and writes until restoration is complete',async()=>{
    const r=await page.evaluate(async()=>{const gate=fixture.deferred();await fixture.fresh({listGate:gate});const c=current.controller;c.changeDraft(fixture.draft());await c.makePreview();await c.save();const blocked={draft:c.hasDraft,writes:current.control.writes.length,prepares:current.control.prepares.length};gate.resolve({version:1,projectId:'safety:project',plans:[]});await fixture.settle();await fixture.preview();return{blocked,preview:!!c.preview,busy:c.isBusy};});
    assert.deepEqual(r.blocked,{draft:false,writes:0,prepares:0});assert.equal(r.preview,true);assert.equal(r.busy,false);
  });
  await check('late cancelled A cannot remove B signature or prevent invalidation after B completes',async()=>{
    const r=await page.evaluate(async()=>{await fixture.fresh();await fixture.preview();const c=current.controller,ctl=current.control,a=fixture.deferred();let calls=0;const original=ctl.read;ctl.read=(...args)=>++calls===1?a.promise:original(...args);
      const old=c.checkCollision();await fixture.settle();c.cancel();const next=c.checkCollision();await fixture.settle();const signature=c.checkedSignature;a.reject(new Error('late source failure'));await Promise.all([old,next]);
      const retained={collision:!!c.collision,signature:c.checkedSignature===signature};current.model.modelMatrix[12]+=1;c.synchronize();return{retained,invalidated:!c.collision};});
    assert.deepEqual(r.retained,{collision:true,signature:true});assert.equal(r.invalidated,true);
  });
  await check('save already sent cannot be cancelled or duplicated; model changes do not abort its request',async()=>{
    await page.evaluate(async()=>{await fixture.fresh();await fixture.preview();const gate=fixture.deferred();window.saveGate=gate;current.control.save=()=>gate.promise;window.saveTask=current.controller.save();await fixture.settle();});
    assert.equal(await page.locator('[data-upp-action="cancel"]').isDisabled(),true);
    const r=await page.evaluate(async()=>{const c=current.controller;c.cancel();await c.save();current.model.modelMatrix[12]+=1;c.synchronize();const pending={writes:current.control.writes.length,aborted:current.control.writes[0].signal?.aborted??false,busy:c.isBusy};saveGate.resolve(structuredClone(current.control.writes[0].plan));await saveTask;return{pending,count:c.getDisplayItems().length,dirty:c.hasDraft};});
    assert.deepEqual(r.pending,{writes:1,aborted:false,busy:true});assert.equal(r.count,1);assert.equal(r.dirty,false);
  });
  await check('permission revocation rejects late preview and releases its GPU candidate without reattachment',async()=>{
    const r=await page.evaluate(async()=>{await fixture.fresh();const gate=fixture.deferred();current.control.prepare=()=>gate.promise;current.controller.changeDraft(fixture.draft());const work=current.controller.makePreview();await fixture.settle();const request=current.control.prepares[0],candidate=fixture.syntheticNode(request.plan,request.key);current.state.context=null;current.controller.synchronize();gate.resolve(candidate);await work;return{destroyed:candidate.primitive.destroyed,nodes:current.control.scene.nodes.size,draft:current.controller.hasDraft};});
    assert.deepEqual(r,{destroyed:true,nodes:0,draft:false});
  });
  await check('photography movement while save is committed cannot abort the request or discard the saved record',async()=>{
    const r=await page.evaluate(async()=>{await fixture.fresh();await fixture.preview();const gate=fixture.deferred();current.control.save=()=>gate.promise;const work=current.controller.save();await fixture.settle();current.photo.tileset.modelMatrix[12]+=1;current.controller.synchronize();
      const pending={aborted:current.control.writes[0].signal?.aborted??false,busy:current.controller.isBusy};gate.resolve(structuredClone(current.control.writes[0].plan));await work;return{pending,items:current.controller.getDisplayItems().length,referenceWarning:current.controller.getDisplayItems()[0]?.detail.includes('参考需复核')};});
    assert.deepEqual(r.pending,{aborted:false,busy:true});assert.equal(r.items,1);assert.equal(r.referenceWarning,true);
  });
  await check('permission revocation during committed save never republishes old-context objects',async()=>{
    const r=await page.evaluate(async()=>{await fixture.fresh();await fixture.preview();const gate=fixture.deferred();current.control.save=()=>gate.promise;const work=current.controller.save();await fixture.settle();const saved=structuredClone(current.control.writes[0].plan);current.state.context=null;current.controller.synchronize();gate.resolve(saved);await work;return{nodes:current.control.scene.nodes.size,items:current.controller.getDisplayItems().length,draft:current.controller.hasDraft};});
    assert.deepEqual(r,{nodes:0,items:0,draft:false});
  });
  await check('failed save retains its editable draft and successful retry writes only one revision',async()=>{
    const r=await page.evaluate(async()=>{await fixture.fresh();await fixture.preview();current.control.save=async()=>{throw new Error('synthetic conflict');};await current.controller.save();const retained={draft:current.controller.hasDraft,preview:!!current.controller.preview,items:current.controller.getDisplayItems().length};current.control.save=async p=>structuredClone(p);await current.controller.save();return{retained,items:current.controller.getDisplayItems().length,dirty:current.controller.hasDraft};});
    assert.deepEqual(r.retained,{draft:true,preview:true,items:0});assert.equal(r.items,1);assert.equal(r.dirty,false);
  });
  await check('lost save/delete responses reconcile committed revisions without duplicating mutations',async()=>{
    const r=await page.evaluate(async()=>{await fixture.fresh();await fixture.preview();current.control.save=async p=>{current.state.plans=[structuredClone(p)];throw new Error('synthetic lost save response');};await current.controller.save();
      const saved={items:current.controller.getDisplayItems().length,writes:current.control.writes.length,dirty:current.controller.hasDraft};const id=current.controller.getDisplayItems()[0]?.id;
      current.control.remove=async()=>{current.state.plans=[];throw new Error('synthetic lost delete response');};const deleted=id?await current.controller.removePlan(id,true):false;
      return{saved,deleted,items:current.controller.getDisplayItems().length,removes:current.control.removes.length};});
    assert.deepEqual(r.saved,{items:1,writes:1,dirty:false});assert.equal(r.deleted,true);assert.equal(r.items,0);assert.equal(r.removes,1);
  });
  await check('pending deletion retains the visible record and refuses cancellation or duplicate deletion',async()=>{
    const r=await page.evaluate(async()=>{await fixture.fresh();await fixture.preview();await current.controller.save();const id=current.controller.getDisplayItems()[0].id,gate=fixture.deferred();current.control.remove=()=>gate.promise;const deletion=current.controller.removePlan(id,true);await fixture.settle();
      current.controller.cancel();await current.controller.removePlan(id,true);const pending={removes:current.control.removes.length,items:current.controller.getDisplayItems().length,aborted:current.control.removes[0].signal?.aborted??false};gate.resolve();const deleted=await deletion;return{pending,deleted,items:current.controller.getDisplayItems().length};});
    assert.deepEqual(r.pending,{removes:1,items:1,aborted:false});assert.equal(r.deleted,true);assert.equal(r.items,0);
  });
  await check('no uncaught browser errors occurred in real controller and panel code',async()=>assert.deepEqual(report.pageErrors,[]));
  await page.screenshot({path:resolve(out,'controller-panel.png'),fullPage:true});report.result='passed';
}catch(error){report.result='failed';report.error=error.stack;if(page)await page.screenshot({path:resolve(out,'failure.png'),fullPage:true}).catch(()=>{});process.exitCode=1;
}finally{await browser?.close();await server.close();report.finishedAt=new Date().toISOString();report.passed=report.checks.filter(c=>c.status==='passed').length;report.failed=report.checks.filter(c=>c.status==='failed').length;await writeFile(resolve(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({result:report.result,passed:report.passed,failed:report.failed,out}));}
