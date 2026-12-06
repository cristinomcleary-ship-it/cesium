/** Real Chromium tab capture of the isolated presentation fixture. Only synthetic pixels and media are used. */
import assert from 'node:assert/strict';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

const output = resolve(process.env.RECORDING_OUT || 'output/presentation-screen-recording');
await mkdir(output, {recursive:true});
const module = process.env.PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
const { chromium } = await import(pathToFileURL(module).href);
const title = 'Isolated Cesium Presentation Recording';
const server = await createServer({ configFile:false, cacheDir:resolve(output,'vite-cache'), optimizeDeps:{noDiscovery:true},
  server:{host:'127.0.0.1',port:5368,strictPort:true,hmr:false,watch:null} });
const report = {checks:[], errors:[], passed:false};
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({channel:'msedge', headless:true, args:[
    '--auto-accept-this-tab-capture', '--auto-select-tab-capture-source-by-title=' + title, '--autoplay-policy=no-user-gesture-required',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-accelerated-video-encode', '--disable-accelerated-video-decode',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ]});
  const page = await browser.newPage({viewport:{width:1440,height:900}, acceptDownloads:true});
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => report.errors.push(String(e)));
  await page.goto(origin + '/tools/fixtures/scene-presentation-ui.html');
  await page.getByRole('button',{name:'打开虚构展示'}).click();
  const toggle = page.locator('[data-sp-record]'), host = page.locator('.sp-record'), panel = page.locator('.sp-record-panel');
  const exportLink = panel.getByRole('link',{name:'导出视频'});
  const again = panel.getByRole('button',{name:'重新录制'});
  await page.evaluate(async title => {
    document.title = title;
    const real = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    window.captures = [];
    navigator.mediaDevices.getDisplayMedia = async options => {
      const stream = await real(options);
      window.captures.push(stream); return stream;
    };
    // Two real video elements backed by independent synthetic camera streams. A DOM marker
    // above them proves the exported video includes more than a Cesium canvas or raw camera.
    for (const [index, color] of ['#e02438', '#26db54'].entries()) {
      const source = document.createElement('canvas');
      source.width = 120; source.height = 90;
      const ctx = source.getContext('2d'); let frame = 0;
      const draw = () => {
        ctx.fillStyle = color; ctx.fillRect(0, 0, 120, 90);
        ctx.fillStyle = '#fff'; ctx.fillRect(++frame % 110, 75, 4, 4);
      };
      draw(); setInterval(draw, 50);
      const video = document.createElement('video'); video.dataset.syntheticCamera = String(index);
      video.muted = video.autoplay = true; video.playsInline = true;
      video.style.cssText = `position:fixed;top:42vh;left:${40+index*11}vw;width:9vw;height:9vh;z-index:4;object-fit:fill`;
      video.srcObject = source.captureStream(20); document.querySelector('[data-sp-camera-windows]').append(video);
      await video.play();
    }
    const marker = document.createElement('span'); marker.dataset.captureMarker = '1';
    marker.style.cssText = 'position:fixed;top:52vh;left:47vw;width:4vw;height:3vh;background:#ef41c9;z-index:4';
    document.querySelector('.scene-presentation').append(marker);
  }, title);
  await toggle.click();
  await page.waitForFunction(()=>document.querySelector('.sp-record').dataset.phase==='recording');
  const surface = await page.evaluate(()=>window.captures[0].getVideoTracks()[0].getSettings().displaySurface);
  assert.equal(surface, 'browser');
  assert.equal(await page.evaluate(()=>window.captures[0].getAudioTracks().length), 0);
  await page.waitForTimeout(1700);
  await toggle.click(); await exportLink.waitFor({state:'visible'});
  await panel.getByRole('button',{name:'预览'}).click();
  await page.waitForFunction(()=>document.querySelector('.sp-record-panel video').currentTime > .15);
  const sampled = await page.evaluate(() => {
    const video = document.querySelector('.sp-record-panel video'), canvas = document.createElement('canvas');
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d'); ctx.drawImage(video,0,0);
    const sample = (x,y) => [...ctx.getImageData(Math.floor(canvas.width*x), Math.floor(canvas.height*y), 1, 1).data].slice(0,3);
    return { red:sample(.445,.45), green:sample(.555,.45), marker:sample(.49,.535), duration:video.duration };
  });
  assert(sampled.red[0]>165 && sampled.red[1]<100 && sampled.green[1]>150 && sampled.green[0]<110, JSON.stringify(sampled));
  assert(sampled.marker[0]>165 && sampled.marker[1]<130 && sampled.marker[2]>130 && sampled.duration>1, JSON.stringify(sampled));
  assert(await page.evaluate(()=>window.captures[0].getTracks().every(t=>t.readyState==='ended') &&
    [...document.querySelectorAll('[data-synthetic-camera]')].every(v=>!v.paused && v.srcObject.active)));
  const downloading = page.waitForEvent('download'); await exportLink.click(); const download = await downloading;
  const filename = download.suggestedFilename(); assert.match(filename,/^展示录屏-.+\.(webm|mp4)$/);
  const file = join(output,filename); await download.saveAs(file); assert((await stat(file)).size>2000);
  report.checks.push({name:'real-current-tab-two-videos-dom-preview-explicit-download',surface,sampled,filename});
  await page.screenshot({path:join(output,'desktop-preview.png')});
  await page.keyboard.press('Escape'); assert(await panel.isHidden()); assert(await host.isVisible());
  for (const size of [{width:1024,height:768},{width:390,height:844},{width:360,height:800}]) {
    await page.setViewportSize(size); const hit = await toggle.evaluate(el=>{
      const box=el.getBoundingClientRect();return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    });
    assert(hit); await toggle.click(); assert(await exportLink.isVisible());
    assert(await panel.evaluate(el=>el.getBoundingClientRect().right<=innerWidth)); await page.keyboard.press('Escape');
  }
  await page.screenshot({path:join(output,'mobile-recording-control.png')}); report.checks.push({name:'desktop-mobile-toggle-and-accessible-result'});
  await page.setViewportSize({width:1440,height:900}); await toggle.click();
  const previous = await exportLink.getAttribute('href');
  await page.evaluate(()=>{ window.nativeCapture=navigator.mediaDevices.getDisplayMedia;
    navigator.mediaDevices.getDisplayMedia=async()=>{throw new DOMException('denied','NotAllowedError');}; });
  await again.click();
  await page.waitForFunction(()=>document.querySelector('[data-record-status]').textContent.includes('未获得'));
  assert.equal(await exportLink.getAttribute('href'),previous);
  await page.evaluate(()=>{ navigator.mediaDevices.getDisplayMedia=()=>new Promise(resolve=>{window.resolveCapture=resolve;}); });
  await again.click(); assert(await toggle.isDisabled());
  await page.locator('[data-sp-action="workbench"]').click();
  assert(await host.isHidden());
  assert(await page.evaluate(async()=>{
    const stream=document.querySelector('[data-synthetic-camera]').srcObject.clone();
    window.resolveCapture(stream); await Promise.resolve(); return stream.getTracks().every(track=>track.readyState==='ended');
  }));
  await page.locator('#fixtureOpen').click(); await toggle.click(); assert.equal(await exportLink.getAttribute('href'),previous);
  await page.evaluate(()=>{navigator.mediaDevices.getDisplayMedia=window.nativeCapture;}); await again.click();
  await page.waitForFunction(()=>document.querySelector('.sp-record').dataset.phase==='recording'); await page.waitForTimeout(500);
  await page.locator('[data-sp-action="workbench"]').click(); await page.waitForFunction(()=>document.querySelector('.sp-record').dataset.phase==='idle');
  assert(await page.evaluate(()=>window.captures.at(-1).getTracks().every(track=>track.readyState==='ended')));
  await page.locator('#fixtureOpen').click(); await toggle.click(); assert.notEqual(await exportLink.getAttribute('href'),previous);
  report.checks.push({name:'denial-preserves-result-late-grant-released-exiting-saves'});
  await again.click(); await page.waitForFunction(()=>document.querySelector('.sp-record').dataset.phase==='recording');
  await page.waitForTimeout(500);
  await page.evaluate(()=>window.captures.at(-1).getVideoTracks()[0].dispatchEvent(new Event('ended')));
  await exportLink.waitFor({state:'visible'});
  await page.evaluate(()=>window.spFixture.update({contextKey:'different-actor'})); assert(await panel.isHidden());
  assert.equal(await panel.locator('a').getAttribute('href'),null);
  report.checks.push({name:'external-sharing-stop-and-account-context-cleanup'});
  await page.evaluate(()=>{
    const original = window.setTimeout.bind(window); window.originalRecordingTimeout = original;
    window.setTimeout = (callback, delay, ...args) => original(callback, delay === 30 * 60 * 1000 ? 1100 : delay, ...args);
  });
  await toggle.click(); await exportLink.waitFor({state:'visible'});
  assert.match(await panel.locator('[data-record-status]').textContent(), /30 分钟/);
  await page.evaluate(()=>{
    window.setTimeout = window.originalRecordingTimeout;
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function(...args) {
      const receive = this.ondataavailable;
      this.ondataavailable = event => {
        const chunk = event.data;
        if (chunk.size) Object.defineProperty(chunk,'size',{value:256*1024*1024});
        receive.call(this,{data:chunk});
      };
      return start.call(this,...args);
    };
  });
  await again.click(); await exportLink.waitFor({state:'visible'});
  assert.match(await panel.locator('[data-record-status]').textContent(), /256 MB/);
  assert(await page.evaluate(()=>window.captures.every(stream=>stream.getTracks().every(track=>track.readyState==='ended'))));
  report.checks.push({name:'simulated-duration-and-size-thresholds-preserve-video'});
  assert.deepEqual(report.errors,[]); report.passed=true;
} catch(error) { report.failure=String(error.stack||error); process.exitCode=1; }
finally { await browser?.close(); await server.close(); await writeFile(join(output,'report.json'),JSON.stringify(report,null,2)); console.log(JSON.stringify(report)); }
