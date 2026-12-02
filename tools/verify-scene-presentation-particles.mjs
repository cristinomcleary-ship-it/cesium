/** Isolated decorative-effects verification. No business server or project data is opened.
 * PARTICLE_VARIANT=baseline records the pre-change renderer; default candidate compares it.
 * PLAYWRIGHT_MODULE, BROWSER_EXECUTABLE, PARTICLE_OUT and PARTICLE_PORT override local defaults.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const variant = process.env.PARTICLE_VARIANT || 'candidate';
const output = resolve(process.env.PARTICLE_OUT || 'output/display-cad-startup-20261203/particles');
const report = { variant, checks: [], pageErrors: [], samples: [], limitations: ['Synthetic presentation only; particle painting timings do not represent Cesium frame time.'] };
await mkdir(output, { recursive: true });
const fixture=await readFile('tools/fixtures/scene-presentation-ui.html','utf8');
const source=fixture.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace("'/src/scenePresentation.ts'", "'./src/scenePresentation.ts'");
const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'js'},bundle:true,format:'esm',outfile:'fixture.js',write:false});
const html=fixture.replace(/<script type="module">[\s\S]*?<\/script>/,'<link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>');
const port=Number(process.env.PARTICLE_PORT || 5303);
const server=createServer((request,response)=>{
  const path=request.url?.split('?')[0], file=bundle.outputFiles.find(item=>item.path.replaceAll('\\','/').endsWith(path));
  response.setHeader('Content-Type',file?(path.endsWith('.css')?'text/css':'text/javascript'):'text/html');
  response.end(file?file.contents:html);
});
let browser;
try {
  await new Promise((done,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',done);});
  console.log('Particle fixture server ready');
  browser = await chromium.launch({ headless: true, timeout:20000, executablePath: process.env.BROWSER_EXECUTABLE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  console.log('Particle fixture loaded');
  await page.waitForFunction(() => !!window.spFixture);
  await page.locator('#fixtureOpen').click();
  await page.locator('[data-sp-effects]').click();
  for (const viewport of [{width:1920,height:1080},{width:1366,height:768},{width:390,height:844}]) {
    console.log('Measure',viewport.width);
    await page.setViewportSize(viewport);
    await page.waitForFunction(() => {
      const canvas=document.querySelector('canvas.sp-atmosphere'), d=spFixture.presentation.effects.diagnostics;
      return Math.abs(d.width-canvas.getBoundingClientRect().width)<1;
    });
    const sample = await page.evaluate(() => {
      const effects = spFixture.presentation.effects, canvas=effects.canvas, ctx=canvas.getContext('2d');
      // Fixed animation time makes the visual comparison independent of page loading speed.
      effects.elapsed=0; effects.draw();
      const root=effects.root.getBoundingClientRect(), center=effects.root.querySelector('.sp-center').getBoundingClientRect();
      const bottom=effects.root.querySelector('.sp-center-bottom').getBoundingClientRect().top;
      const scale=effects.diagnostics.pixelRatio, data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let visiblePixels=0, brightPixels=0, alphaSum=0;
      const left=Math.max(0,Math.ceil((center.left-root.left)*scale));
      const right=Math.min(canvas.width,Math.floor((center.right-root.left)*scale));
      const top=Math.max(0,Math.ceil((center.top-root.top)*scale));
      const end=Math.min(canvas.height,Math.floor((bottom-root.top)*scale));
      for(let y=top;y<end;y++) for(let x=left;x<right;x++) {
        const alpha=data[(y*canvas.width+x)*4+3];
        if(alpha>=32)visiblePixels++; if(alpha>=128)brightPixels++; alphaSum+=alpha;
      }
      const timings=[];
      for(let i=0;i<60;i++) {
        effects.elapsed=i/24; const start=performance.now(); effects.draw();
        // Readback flushes the Canvas commands; report this conservative paint cost explicitly.
        ctx.getImageData(0,0,1,1); timings.push(performance.now()-start);
      }
      timings.sort((a,b)=>a-b); effects.elapsed=0; effects.draw();
      return {viewport:{width:innerWidth,height:innerHeight}, diagnostics:effects.diagnostics,
        pixels:canvas.width*canvas.height, visiblePixels, brightPixels, alphaSum,
        centerPixels:(right-left)*(end-top), paintWithReadbackMs:{median:timings[30],p95:timings[57],max:timings[59]}};
    });
    assert(sample.pixels<=2_600_000 && sample.diagnostics.particleCount<=72);
    assert(sample.visiblePixels>0, 'Particle surface is empty');
    if(variant !== 'baseline') {
      assert(sample.brightPixels>=80, 'Too few clearly visible particle pixels');
      assert(sample.visiblePixels/sample.centerPixels<0.025, 'Particles cover too much of the engineering scene');
      assert(sample.paintWithReadbackMs.p95<16, 'Decorative painting exceeds one 60 Hz frame');
    }
    report.samples.push(sample);
    await page.screenshot({path:join(output,`${variant}-${viewport.width}.png`)});
    if(viewport.width===390 && variant!=='baseline') {
      const scroll=await page.evaluate(()=>{
        const effects=spFixture.presentation.effects, root=effects.root, before={...effects.region};
        root.scrollTop=300;effects.resize();const after={...effects.region},offset=root.scrollTop;
        root.scrollTop=0;effects.resize();return{before,after,offset};
      });
      assert(scroll.offset>0);assert.deepEqual(scroll.after,scroll.before);
      report.checks.push({name:'mobile scroll and resize keep particles in the scene',status:'passed'});
    }
  }
  await page.setViewportSize({width:1920,height:1080});
  await page.locator('[data-sp-effects]').click();
  const before=await page.evaluate(()=>spFixture.presentation.effects.diagnostics.frames);
  await page.waitForTimeout(1100);
  const active=await page.evaluate(()=>({...spFixture.presentation.effects.diagnostics,...spFixture.animationProbe.snapshot()}));
  assert(active.frames>before && active.frames-before<=29 && active.pendingFrames===1);
  report.checks.push({name:'bounded animation and canvas budgets',status:'passed'});
  for(const mode of ['pause','hidden','reduced','close']) {
    if(mode==='pause')await page.locator('[data-sp-effects]').click();
    if(mode==='hidden')await page.evaluate(()=>spFixture.animationProbe.setDocumentHidden(true));
    if(mode==='reduced')await page.emulateMedia({reducedMotion:'reduce'});
    if(mode==='close')await page.evaluate(()=>spFixture.presentation.close());
    await page.waitForFunction(()=>!spFixture.presentation.effects.diagnostics.running);
    const start=await page.evaluate(()=>spFixture.presentation.effects.diagnostics.frames);
    await page.waitForTimeout(150);
    const stopped=await page.evaluate(()=>({...spFixture.presentation.effects.diagnostics,...spFixture.animationProbe.snapshot()}));
    assert.equal(stopped.frames,start);assert.equal(stopped.pendingFrames,0);
    if(mode==='pause')await page.locator('[data-sp-effects]').click();
    if(mode==='hidden')await page.evaluate(()=>spFixture.animationProbe.setDocumentHidden(null));
    if(mode==='reduced')await page.emulateMedia({reducedMotion:'no-preference'});
    report.checks.push({name:`${mode} stops drawing`,status:'passed'});
  }
  const disposed=await page.evaluate(()=>{spFixture.presentation.dispose();return{...spFixture.animationProbe.snapshot(),canReopen:spFixture.presentation.open()};});
  assert.equal(disposed.pendingFrames,0);assert.equal(disposed.canReopen,false);
  assert.deepEqual(disposed.externalListeners.filter(item=>['resize','visibilitychange','change','keydown'].includes(item.type)),[]);
  report.checks.push({name:'dispose releases listeners and animation',status:'passed'});
  if(variant !== 'baseline') {
    try {
      const baseline=JSON.parse(await readFile(join(output,'baseline.json'),'utf8'));
      report.comparison=report.samples.map((sample,index)=>({width:sample.viewport.width,
        brightPixelRatio:sample.brightPixels/Math.max(1,baseline.samples[index].brightPixels),
        visiblePixelRatio:sample.visiblePixels/Math.max(1,baseline.samples[index].visiblePixels),
        baselinePaintMs:baseline.samples[index].paintWithReadbackMs,candidatePaintMs:sample.paintWithReadbackMs}));
      for(const result of report.comparison)assert(result.brightPixelRatio>=3,'Visibility did not improve over baseline');
      report.checks.push({name:'at least threefold bright-pixel visibility vs baseline',status:'passed'});
    } catch(error) { if(error.code!=='ENOENT')throw error; report.limitations.push('No prior baseline.json available; only absolute visibility and resource budgets checked.'); }
  }
  assert.deepEqual(report.pageErrors,[]);
  report.result='passed';
} catch(error) { report.result='failed';report.error=String(error.stack||error);process.exitCode=1; }
finally {
  await browser?.close();server.closeAllConnections();await new Promise(done=>server.close(done));
  await writeFile(join(output,`${variant}.json`),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
}
