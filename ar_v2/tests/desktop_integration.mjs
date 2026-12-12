// Synthetic shell only. Requests to the real Python API and its scene artifacts are never intercepted.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { build } from 'esbuild';
const [port, tile] = process.argv.slice(2);
const api = 'http://127.0.0.1:' + port;
const { chromium } = createRequire(import.meta.url)(process.env.AR_V2_PLAYWRIGHT_MODULE ||
  join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const title = 'AR V2 synthetic capture';
const bundle = await build({ entryPoints: ['ar_v2/web/viewer.ts'], outdir: 'in-memory', bundle: true, write: false });
const shell = await build({ stdin: { resolveDir: process.cwd(), contents: `
  import { bindRecordingArNavigation } from './src/recordingArNavigation.ts';
  import { PresentationScreenRecorder } from './src/presentationScreenRecorder.ts';
  const recorder = new PresentationScreenRecorder(document.querySelector('#record'));
  recorder.setActive(true);
  bindRecordingArNavigation(document.querySelector('a'), () => recorder.hasActiveCapture, new AbortController().signal);
` }, bundle: true, write: false });
const browser = await chromium.launch({ channel:'msedge', headless:true, args:[
  '--auto-accept-this-tab-capture', '--auto-select-tab-capture-source-by-title=' + title,
  '--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
] });
const errors = [], hosts = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', error => { errors.push(error.message); console.error(error); });
  page.on('requestfailed', request => console.error('Request failed:', request.url(), request.failure()?.errorText));
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
  const viewerUrl = '/__ar_test/ar-v2.html?api=' + encodeURIComponent(api);
  for (const localPort of [5173, 5289]) {
    const server = createServer((request, response) => {
      const name = new URL(request.url, 'http://127.0.0.1').pathname;
      const send = (type, data) => { response.writeHead(200, {'Content-Type':type+'; charset=utf-8'}); response.end(data); };
      if (name === '/__ar_test/shell.js') return send('text/javascript', shell.outputFiles[0].text);
      if (name === '/__ar_test/viewer.js' || name === '/__ar_test/viewer.css') return send(
        name.endsWith('.css') ? 'text/css' : 'text/javascript', bundle.outputFiles.find(f=>f.path.endsWith(name.split('/').pop())).text);
      if (name === '/__ar_test/ar-v2.html') return send('text/html',
        '<!DOCTYPE html><meta charset="utf-8"><link rel="stylesheet" href="./viewer.css"><div id="app"></div><script type="module" src="./viewer.js"></script>');
      if (name === '/__ar_test/') return send('text/html', `<title>${title}</title><div class="shell"><a href="${viewerUrl}">AR V2</a></div>
        <div id="record"></div><script src="./shell.js"></script>`);
      response.writeHead(name === '/favicon.ico' ? 204 : 404); response.end();
    });
    server.listen(localPort, '127.0.0.1');
    await once(server, 'listening');
    hosts.push(server);
  }
  const run = async (view, command, expected='COMPLETED') => {
    const accepted = page.waitForResponse(r => r.url() === api + '/api/jobs' && r.request().method() === 'POST');
    await view.locator('[data-command="' + command + '"]').click();
    const response = await accepted;
    assert.equal(response.status(), 202);
    const { job_id } = await response.json();
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const report = await (await fetch(api + '/api/status')).json();
      const job = report.jobs.find(entry => entry.job_id === job_id);
      if (job && !['QUEUED','RUNNING'].includes(job.status)) {
        assert.equal(job.status, expected, job.error);
        if (command === 'doctor') {
          const doctor = report.products['doctor.json'];
          assert.equal(doctor?.renderer_regression?.status, 'PASSED', JSON.stringify(doctor?.webgl));
        }
        console.log(command, expected);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw Error('Timed out: ' + command);
  };
  const waitLoaded = view => view.locator('#pose').filter({hasText:'固定场景已载入'}).waitFor();
  await page.goto('http://127.0.0.1:5173' + viewerUrl);
  await page.locator('#connection').filter({hasText:'已连接'}).waitFor({timeout:10000});
  await run(page, 'doctor');
  await run(page, 'prepare-scene');
  await waitLoaded(page);
  await page.goto('http://127.0.0.1:5289' + viewerUrl);
  await waitLoaded(page);
  const oldCanvas = await page.locator('#scene').elementHandle();
  const tileset = JSON.parse(await readFile(tile, 'utf8'));
  await writeFile(tile, JSON.stringify({...tileset, root:{...tileset.root, content:{uri:'missing.b3dm'}}}));
  await run(page, 'prepare-scene', 'FAILED');
  await page.locator('#pose').filter({hasText:'保留上次有效场景'}).waitFor();
  assert(await oldCanvas.evaluate(element => element.isConnected));
  assert(await page.locator('#load').isDisabled());
  assert.match(await page.locator('#connection').textContent(), /已连接/);
  tileset.root.transform[13] += 1;
  await writeFile(tile, JSON.stringify(tileset));
  await run(page, 'prepare-scene');
  await waitLoaded(page);
  assert(!await oldCanvas.evaluate(element => element.isConnected));
  await page.goto('http://127.0.0.1:5289/__ar_test/');
  await page.locator('[data-sp-record]').click();
  await page.locator('#record[data-phase="recording"]').waitFor();
  await page.locator('.shell a').click();
  const frame = page.frameLocator('iframe');
  await waitLoaded(frame);
  await run(frame, 'prepare-scene');
  await frame.locator('header a').click();
  await page.locator('iframe').waitFor({state:'detached'});
  assert.equal(await page.locator('#record').getAttribute('data-phase'), 'recording');
  await page.locator('[data-sp-record]').click();
  await page.locator('#record a[download]').waitFor();
  assert(await page.locator('#record a').evaluate(async a => (await (await fetch(a.href)).blob()).size > 0));
  assert.deepEqual(errors, []);
  console.log('PASS independent 5173, direct 5289, failure recovery, active tab recording iframe and return');
} finally {
  for (const host of hosts) { host.closeAllConnections(); host.close(); }
  await browser.close();
}
