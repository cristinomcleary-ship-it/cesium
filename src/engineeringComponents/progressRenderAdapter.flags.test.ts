import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root=resolve(import.meta.dirname,'../..'),out=join(root,'output/engineering-progress-tests');mkdirSync(out,{recursive:true});
const built=await build({entryPoints:[join(root,'src/engineeringComponents/progressRenderAdapter.ts')],bundle:true,write:false,platform:'node',format:'esm',target:'node24',external:['cesium']});
const file=join(mkdtempSync(join(out,'native-flags-')),'adapter.mjs');writeFileSync(file,built.outputFiles[0].text);
const {syncProgressCommandFlags}=await import(pathToFileURL(file).href);
const DrawCommand=(Cesium as any).DrawCommand;
const flags=['cull','occlude','executeInClosestFrustum','debugShowBoundingVolume','castShadows','receiveShadows','pickOnly','depthForTranslucentClassification'];

test('real Cesium DrawCommand flag synchronization preserves all bits, dirty semantics and source ownership',()=>{
 assert.equal((Cesium as any).VERSION,'1.144.0');
 const source=new DrawCommand(),target=new DrawCommand();
 for(const key of flags)source[key]=false;
 syncProgressCommandFlags(source,target);
 for(const key of flags)for(const value of [true,false]){
  source[key]=value;source.dirty=false;target.dirty=false;
  const before=Object.getOwnPropertyDescriptors(source),old=target._flags;
  syncProgressCommandFlags(source,target);
  assert.equal(target._flags,source._flags);assert.equal(target.dirty,old!==source._flags);assert.deepEqual(Object.getOwnPropertyDescriptors(source),before);
  for(const name of flags)assert.equal(target[name],source[name]);
  target.dirty=false;syncProgressCommandFlags(source,target);assert.equal(target.dirty,false,'unchanged flags must not rebuild derived commands');
 }
});

test('unrecognized command objects retain accessor behavior without private-field assumptions',()=>{
 const source=Object.fromEntries(flags.map((key,i)=>[key,i%2===0])),target:Record<string,unknown>={};
 syncProgressCommandFlags(source,target);assert.deepEqual(target,source);assert.equal(Object.hasOwn(target,'_flags'),false);
});
