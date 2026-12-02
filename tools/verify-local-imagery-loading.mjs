import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { writeArrayBuffer } from 'geotiff';
import initSqlJs from 'sql.js';
const output = resolve(process.env.IMAGERY_VERIFY_OUT || 'output/display-cad-startup-20261203');
const base = process.env.BASE_URL || 'http://127.0.0.1:5291';
const { chromium } = await import(pathToFileURL(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')).href);
const bytes = new Uint8Array(writeArrayBuffer(new Uint8Array([255,0,0,0,255,0,0,0,255,255,255,255]), { width:2,height:2,PhotometricInterpretation:2,ModelPixelScale:[.001,.001,0],ModelTiepoint:[0,0,0,121,31,0],GeographicTypeGeoKey:4326 }));
const SQL = await initSqlJs(), db = new SQL.Database();
db.run('CREATE TABLE metadata (name TEXT,value TEXT); CREATE TABLE tiles (zoom_level INTEGER,tile_column INTEGER,tile_row INTEGER,tile_data BLOB)');
db.run("INSERT INTO metadata VALUES ('name','Synthetic raster'),('format','png'),('bounds','120,30,121,31')");
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==','base64');
db.run('INSERT INTO tiles VALUES (0,0,0,?)',[png]); const mb = db.export(); db.close();
const report = { checks:[], pageErrors:[], productionDataReadOrModified:false };
let browser;
try {
  browser = await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const page = await browser.newPage(); page.on('pageerror', error=>report.pageErrors.push(error.message));
  await page.route(base+'/imagery-test.html', route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body>Isolated imagery loader</body></html>'}));
  await page.goto(base+'/imagery-test.html');
  const results = await page.evaluate(async ({tiff,mb,png})=>{
    const {loadLocalImagery}=await import('/src/localImagery.ts');
    const before=performance.getEntriesByType('resource').filter(e=>/geotiff|sql-wasm\.js|sql__js/.test(e.name)).map(e=>e.name);
    if(before.length)throw new Error('Optional decoders loaded before an imagery request');
    const bounds={west:120,south:30,east:121,north:31}, results=[];
    for(const [name,data] of [['sample.png',png],['sample.tif',tiff],['sample.mbtiles',mb]]){
      const result=await loadLocalImagery(new File([new Uint8Array(data)],name),bounds);
      const image=await result.provider.requestImage(0,0,0);
      results.push({name,width:image.width,height:image.height,details:result.details,rectangle:[result.rectangle.west,result.rectangle.south,result.rectangle.east,result.rectangle.north]});
      image.close?.();result.dispose();result.dispose();
    }
    let invalid=false;try{await loadLocalImagery(new File([new Uint8Array([0,1,2])],'invalid.mbtiles'),bounds);}catch{invalid=true;}
    return {results,invalid,initialDecoders:before.length};
  },{tiff:[...bytes],mb:[...mb],png:[...png]});
  assert.equal(results.initialDecoders,0);assert.equal(results.results.length,3);assert.equal(results.results[1].width,2);assert.equal(results.invalid,true);assert.deepEqual(report.pageErrors,[]);
  report.checks=results;report.status='passed';
}catch(error){report.status='failed';report.error=String(error.stack);process.exitCode=1;}
finally{await browser?.close();await mkdir(output,{recursive:true});await writeFile(join(output,'imagery-loading.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
