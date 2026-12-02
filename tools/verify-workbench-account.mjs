/** Native account-dialog, draft and railway-detail acceptance.
 * Creates a new empty isolated Vite data directory; never targets production.
 * No account, task or issue is saved. Railway records exist only in browser memory.
 * Optional: PLAYWRIGHT_MODULE, BROWSER_EXECUTABLE, ACCOUNT_VERIFY_OUT.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

const require=createRequire(import.meta.url);
const output=resolve(process.env.ACCOUNT_VERIFY_OUT||'output/workbench-hud-20261202/account');
await mkdir(output,{recursive:true});await mkdir('tmp',{recursive:true});
const dataDirectory=await mkdtemp(resolve('tmp/workbench-account-'));
for(const name of ['CESIUM_DATA_DIR','CESIUM_MANAGEMENT_DATA_DIR','CESIUM_SAFETY_DATA_DIR'])process.env[name]=dataDirectory;
process.env.CESIUM_VITE_CACHE_DIR='.vite/workbench-account-check';
const report={classification:'real-main-native-dialog-with-isolated-empty-store-and-memory-only-rail-records',startedAt:new Date().toISOString(),dataDirectory,checks:[],screenshots:[],pageErrors:[],httpErrors:[],businessWrites:[],viewPreferenceWrites:[],syntheticConditionReads:[],limitations:['Draft controls exercise the isolated local-owner permission chain without saving credentials or member changes.','Task and issue detail checks use an already-filtered synthetic snapshot in memory; server authorization is covered by the separate existing permission suite.']};
let server,browser,context,page,base,phase='startup';
const dialog=()=>page.locator('#workbenchAccountDialog');
const mg=action=>dialog().locator(`[data-mg-action="${action}"]:visible`).first();
const field=name=>dialog().locator(`[data-mg-field="${name}"]`);
const oldShells='.management-studio:not(.workbench-account-panel),.safety-dashboard,#mg-header,#mg-nav,#mg-workspace,#mg-scene-workspace';

async function loadPlaywright(){
 const candidates=process.env.PLAYWRIGHT_MODULE?[process.env.PLAYWRIGHT_MODULE]:['playwright',join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')];
 for(const candidate of candidates)try{return require(candidate);}catch(error){if(error.code==='ERR_REQUIRE_ESM')return import(isAbsolute(candidate)?pathToFileURL(candidate).href:candidate);if(error.code!=='MODULE_NOT_FOUND')throw error;}
 throw new Error('Set PLAYWRIGHT_MODULE to an installed Playwright package.');
}
async function save(){await writeFile(join(output,'account-dialog-report.json'),JSON.stringify(report,null,2));}
async function shot(name){const path=join(output,name+'.png');await page.screenshot({path,animations:'disabled',timeout:15000});report.screenshots.push(path);}
async function check(name,run){phase=name;const item={name,status:'running'};report.checks.push(item);try{item.evidence=await run();item.status='passed';console.log('PASS',name);}catch(error){item.status='failed';item.error=String(error.stack||error);console.error('FAIL',name,error.message);await shot('failure-'+name.replace(/[^a-z0-9]+/gi,'-')).catch(()=>{});}await save();}
async function fresh(){
 await page.goto(base,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.__managementWorkspace?.ui?.getSnapshot()?.projectId,undefined,{timeout:60000});
 await page.evaluate(()=>{const viewer=window.__managementWorkspace.viewer;viewer.camera.cancelFlight();window.__accountViewer={viewer,canvas:viewer.canvas};});
}
async function openAccount(){
 if(!await page.locator('.function-centers').isVisible())await page.locator('.function-centers-toggle').click();
 await page.locator('#openWorkbenchAccount').click();await dialog().waitFor({state:'visible'});
 assert(await dialog().evaluate(el=>el instanceof HTMLDialogElement&&el.matches(':modal')));
}
async function assertWorkbenchRetained(){
 assert.equal(await page.locator(oldShells).count(),0,'A retired full-screen shell was mounted');
 const state=await page.evaluate(()=>({managementOpen:window.__managementWorkspace.isOpen,safetyOpen:window.__safetyWorkspace.isOpen,oldClasses:[...document.body.classList].filter(name=>['management-studio-open','management-studio-scene','safety-workspace-open'].includes(name)),sameViewer:window.__managementWorkspace.viewer===window.__accountViewer.viewer,sameCanvas:window.__managementWorkspace.viewer.canvas===window.__accountViewer.canvas}));
 assert(!state.managementOpen&&!state.safetyOpen);assert.deepEqual(state.oldClasses,[]);assert(state.sameViewer&&state.sameCanvas);return state;
}

try{
 server=await createServer({server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false,watch:null}});await server.listen();await server.watcher.close();
 base=`http://127.0.0.1:${server.httpServer.address().port}`;report.base=base;
 const {chromium}=await loadPlaywright();
 const executable=process.env.BROWSER_EXECUTABLE||[process.env['ProgramFiles(x86)']&&join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),process.env.ProgramFiles&&join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe')].filter(Boolean).find(existsSync);
 browser=await chromium.launch({headless:true,...executable?{executablePath:executable}:{},args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.route('**/__basemap/**',route=>route.fulfill({status:200,contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==','base64')}));
 await context.route('**/__management/tasks/qa-dialog-task/conditions*',route=>{
  report.syntheticConditionReads.push(route.request().url());
  return route.fulfill({status:200,json:{taskId:'qa-dialog-task',taskRevision:1,dataVersion:2,policy:null,stages:{start:[],completion:[]},evaluatedAt:new Date().toISOString()}});
 });
 page=await context.newPage();page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(60000);
 page.on('pageerror',error=>report.pageErrors.push({phase,message:error.message}));
 page.on('response',response=>{if(response.status()>=400)report.httpErrors.push({phase,status:response.status(),url:response.url()});});
 page.on('request',request=>{const path=new URL(request.url()).pathname;if(!['GET','HEAD','OPTIONS'].includes(request.method())&&path.startsWith('/__')){const item={phase,method:request.method(),path};(path==='/__library/view'?report.viewPreferenceWrites:report.businessWrites).push(item);}});
 await fresh();

 await check('member permission draft survives Escape cancellation and explicit discard closes it',async()=>{
  await openAccount();await mg('settings').click();await dialog().locator('[data-mg-command="member.save"]:visible').first().click();
  const initial=await field('displayName').inputValue();
  await field('displayName').fill('虚构权限草稿保留');await field('username').fill('synthetic-draft-only');
  const edited={displayName:await field('displayName').inputValue(),username:await field('username').inputValue()};
  await page.keyboard.press('Escape');
  const warning=dialog().locator('[aria-label="处理未保存草稿"]');await warning.waitFor({state:'visible'});assert(await dialog().isVisible());
  assert.equal(await field('displayName').inputValue(),edited.displayName);
  await mg('continue-edit').click();await warning.waitFor({state:'hidden'});
  assert.equal(await field('displayName').inputValue(),edited.displayName);assert.equal(await field('username').inputValue(),edited.username);
  await shot('account-draft-retained');await assertWorkbenchRetained();
  await page.keyboard.press('Escape');await warning.waitFor({state:'visible'});await mg('discard-draft').click();await dialog().waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>!!window.__managementWorkspace.ui.draft),false);
  await openAccount();await mg('settings').click();await dialog().locator('[data-mg-command="member.save"]:visible').first().click();
  assert.equal(await field('displayName').inputValue(),initial,'Discarded draft returned from local draft storage');
  await page.keyboard.press('Escape');await dialog().waitFor({state:'hidden'});
  return{cancelPreservedFields:true,discardClosedDialog:true,discardClearedDraft:true,savedMemberChanges:0,...await assertWorkbenchRetained()};
 });

 await fresh();
 await page.evaluate(async()=>{
  const workspace=window.__managementWorkspace;await workspace.refreshMachineryContext();clearInterval(workspace.machineryRefreshTimer);
  const snapshot=structuredClone(workspace.ui.getSnapshot()),now=new Date().toISOString();snapshot.revision++;
  const common={projectId:snapshot.projectId,revision:1,createdAt:now,updatedAt:now,createdBy:snapshot.session.userId,ownerId:snapshot.session.userId};
  snapshot.collections.tasks.push({...common,id:'qa-dialog-task',name:'虚构邻营可见任务',status:'published',areaIds:[],predecessorIds:[],planVersion:1});
  snapshot.collections.issues.push({...common,id:'qa-dialog-issue',name:'虚构邻营可见处置单',status:'open',kind:'quality',severity:'low',taskId:'qa-dialog-task'});
  workspace.ui.acceptExternalSnapshot(snapshot);
  if(!workspace.data.collections.tasks.some(item=>item.id==='qa-dialog-task'))throw new Error('Synthetic visible snapshot did not reach the real workspace');
 });
 await check('visible railway task and issue callbacks open real details without the retired workspace',async()=>{
  const evidence=[];
  for(const [method,kind,id,title] of [['openRailSafetyTasks','tasks','qa-dialog-task','虚构邻营可见任务'],['openRailSafetyIssue','issues','qa-dialog-issue','虚构邻营可见处置单']]){
   await page.evaluate(async({method,id})=>{await window.__managementWorkspace[method](id);},{method,id});
   await dialog().waitFor({state:'visible'});assert((await dialog().textContent()).includes(title));
   assert.deepEqual(await page.evaluate(()=>{const selected=window.__managementWorkspace.ui.getSelection();return{kind:selected?.kind,id:selected?.id};}),{kind,id});
   await shot('account-detail-'+kind);evidence.push({kind,id,...await assertWorkbenchRetained()});
   await page.keyboard.press('Escape');await dialog().waitFor({state:'hidden'});
  }
  return{records:'Synthetic records added only to the current filtered in-memory snapshot; no task or issue creation API used.',details:evidence};
 });
 await check('records absent from the visible snapshot cannot open a detail dialog',async()=>{
  const result=await page.evaluate(async()=>{
   const workspace=window.__managementWorkspace,ui=workspace.ui,before=JSON.stringify(ui.getSelection());
   const directTask=ui.openWorkbenchRecord('tasks','qa-denied-task'),directIssue=ui.openWorkbenchRecord('issues','qa-denied-issue');
   await workspace.openRailSafetyTasks('qa-denied-task');const taskMessage=workspace.feedback.textContent;
   await workspace.openRailSafetyIssue('qa-denied-issue');const issueMessage=workspace.feedback.textContent;
   return{directTask,directIssue,selectionUnchanged:JSON.stringify(ui.getSelection())===before,dialogOpen:document.querySelector('#workbenchAccountDialog').open,taskMessage,issueMessage};
  });
  assert.equal(result.directTask,false);assert.equal(result.directIssue,false);assert(result.selectionUnchanged&&!result.dialogOpen);
  assert(result.taskMessage.includes('不可见')&&result.issueMessage.includes('不可见'));return{...result,...await assertWorkbenchRetained()};
 });
 await check('draft and detail verification made no business writes or uncaught errors',async()=>{
  assert.deepEqual(report.businessWrites,[]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.httpErrors,[]);
  return{businessWrites:0,pageErrors:0,httpErrors:0,viewPreferenceWrites:report.viewPreferenceWrites.length,syntheticConditionReads:report.syntheticConditionReads.length};
 });
}catch(error){report.failure=String(error.stack||error);console.error(error);if(page)await shot('unexpected-failure').catch(()=>{});}
finally{
 report.finishedAt=new Date().toISOString();report.passed=report.checks.filter(item=>item.status==='passed').length;report.failed=report.checks.filter(item=>item.status==='failed').length;report.result=report.failure||report.failed?'failed':'passed';
 await save();await context?.close();await browser?.close();await server?.close();console.log(JSON.stringify({result:report.result,passed:report.passed,failed:report.failed,report:join(output,'account-dialog-report.json')}));if(report.result!=='passed')process.exitCode=1;
}
