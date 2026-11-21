import { createSharedPixelCheck } from './engineering-progress-shared-pixels';
import { Cartesian2, Cartesian3, Color, EllipsoidTerrainProvider, Matrix4, Model, Transforms, Viewer } from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { EngineeringRenderAdapter } from '../../src/engineeringComponents/renderAdapter';
import { EngineeringOcclusionRenderer } from '../../src/engineeringComponents/occlusion';
import { EngineeringProgressRenderAdapter, type EngineeringProgressStatus } from '../../src/engineeringComponents/progressRenderAdapter';
import { projectEngineeringTriangles } from '../../src/engineeringComponents/footprints';
import { readRuntimeModelGeometry } from '../../src/modelContactOcclusion/runtimeGeometry';
import { readGlbJson, parseEngineeringCatalog, createEngineeringModelBindings, parseEngineeringStructure } from '../../src/engineeringComponents/catalog';
import { HologramScene } from '../../src/engineeringHologram/scene';
import { measureHologramGeometry, automaticAnnotation } from '../../src/engineeringHologram/measurements';
import { defaultHologramDisplay } from '../../src/engineeringHologram/types';
import { renderFixtureFrames } from './render-fixture-frames';

(window as unknown as { CESIUM_BASE_URL: string }).CESIUM_BASE_URL = '/__engineering_cesium/';
const unit = new URL(location.href).searchParams.get('unit')!;
const startedAt=performance.now();
const viewer = new Viewer('scene', { animation:false,timeline:false,baseLayer:false,terrainProvider:new EllipsoidTerrainProvider(),geocoder:false,
  homeButton:false,sceneModePicker:false,baseLayerPicker:false,navigationHelpButton:false,fullscreenButton:false,selectionIndicator:false,infoBox:false,
  requestRenderMode:true,contextOptions:{webgl:{preserveDrawingBuffer:true,antialias:false}} });
viewer.scene.globe.show=false;viewer.scene.skyAtmosphere.show=false;viewer.scene.skyBox.show=false;viewer.scene.sun.show=false;viewer.scene.moon.show=false;
viewer.scene.backgroundColor=Color.fromBytes(12,18,24);viewer.scene.postProcessStages.fxaa.enabled=false;
const errors:string[]=[];viewer.scene.renderError.addEventListener((_scene,error)=>errors.push(String(error.stack||error)));
const url=`/__engineering_real/${encodeURIComponent(unit)}.glb`;
const bytes=await (await fetch(url)).arrayBuffer();
const sourceHash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
const meta=await(await fetch('/__engineering_real/meta.json')).json();
const catalog=parseEngineeringCatalog(meta.catalog,{assetFingerprint:meta.fingerprint,structureIndex:meta.index});
const bindings=createEngineeringModelBindings(catalog,readGlbJson(bytes),unit==='FULL'?{}:{unitId:unit}).bindings;
const frame=Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(121,31,0));
const model=await Model.fromGltfAsync({url,modelMatrix:frame,id:{engineeringModelId:unit},incrementallyLoadTextures:false});viewer.scene.primitives.add(model);
await new Promise<void>((resolve,reject)=>{const stop=viewer.scene.postRender.addEventListener(()=>{if(model.ready){clearTimeout(timer);stop();resolve();}else viewer.scene.requestRender();});
  const timer=setTimeout(()=>{stop();reject(Error('Real GLB ready timeout'));},45000);viewer.scene.requestRender();});
const loadedAt=performance.now(),timings:Record<string,number>={loadMilliseconds:loadedAt-startedAt};
const referenceIds=new Set<string>(unit==='FULL'?catalog.items.filter(i=>i.kind==='reference').map(i=>i.id):[]);
for(const id of referenceIds)model.getNode(id).show=false;
const normal=Cartesian3.normalize(Matrix4.multiplyByPointAsVector(frame,new Cartesian3(0,.15,-1),new Cartesian3()),new Cartesian3());
const up=Cartesian3.normalize(Matrix4.multiplyByPointAsVector(frame,new Cartesian3(0,1,.15),new Cartesian3()),new Cartesian3());
const modelMatrixBefore=Matrix4.toArray(model.modelMatrix);
const frames=()=>renderFixtureFrames(viewer.scene,5,()=>errors);
const fullSphere=model.boundingSphere;
const cameraAt=(sphere:typeof fullSphere)=>{viewer.camera.setView({destination:Cartesian3.subtract(sphere.center,Cartesian3.multiplyByScalar(normal,Math.max(15,sphere.radius*3.5),new Cartesian3()),new Cartesian3()),orientation:{direction:normal,up}});viewer.camera.frustum.near=.5;};
cameraAt(fullSphere);await frames();
let measureStart=performance.now();await frames();timings.baselineFiveFramesMilliseconds=performance.now()-measureStart;
const adapter=new EngineeringRenderAdapter(viewer,model,bindings), renderer=new EngineeringOcclusionRenderer(viewer);renderer.add(adapter);
adapter.applyStates(bindings.map(binding=>({...binding,visible:!referenceIds.has(binding.componentId),occlusion:false})));
await frames();measureStart=performance.now();await frames();timings.adapterInactiveFiveFramesMilliseconds=performance.now()-measureStart;
let chosen=unit==='TN021'?'TN021_tunnel_roof_01':'A001_cap_01';
let windowPosition:Cartesian2|undefined,pickedWorld:Cartesian3|undefined;
const focus=async(id:string)=>{
  chosen=id;const sphere=adapter.getComponentBounds(chosen)!;cameraAt(sphere);renderer.setEnabled(false);adapter.setSelection([]);
  adapter.applyStates(bindings.map(binding=>({...binding,visible:binding.componentId===chosen,occlusion:binding.componentId===chosen})));await frames();
  windowPosition=undefined;pickedWorld=undefined;
  for(let radius=0;radius<200&&!windowPosition;radius+=20){for(let angle=0;angle<360&&!windowPosition;angle+=45){
    const p=new Cartesian2(viewer.canvas.clientWidth/2+radius*Math.cos(angle*Math.PI/180),viewer.canvas.clientHeight/2+radius*Math.sin(angle*Math.PI/180));
    if(adapter.componentIdFromPick(viewer.scene.pick(p))===chosen){windowPosition=p;pickedWorld=viewer.scene.pickPosition(p);}
  }}
  if(!windowPosition||!pickedWorld)throw Error(`Cannot pick real sample ${chosen}`);
  renderer.setDetectionPlane({center:Cartesian3.add(pickedWorld,Cartesian3.multiplyByScalar(normal,Math.max(2,sphere.radius),new Cartesian3()),new Cartesian3()),
    normal,width:Math.max(10,sphere.radius*6),height:Math.max(10,sphere.radius*6),color:new Color(1,.45,0,1)});
};
await focus(chosen);
const context=(viewer.scene as unknown as {context:{readPixels(options:object):Uint8Array}}).context;
const read=()=>{
  const x=Math.floor(windowPosition!.x*viewer.scene.drawingBufferWidth/viewer.canvas.clientWidth),y=Math.floor((viewer.canvas.clientHeight-windowPosition!.y)*viewer.scene.drawingBufferHeight/viewer.canvas.clientHeight);
  const main=[...context.readPixels({x,y,width:1,height:1})],pick=adapter.componentIdFromPick(viewer.scene.pick(windowPosition!));
  return {sourceHash,assetFingerprint:catalog.fingerprint,unit,chosen,count:bindings.length,physicalCount:bindings.length-referenceIds.size,timings:{...timings},stats:renderer.getStats(),pick,main,
    independent:renderer.readDetectionPixel(x,y),depth:renderer.readDepthPixel(x,y),modelMatrix:Matrix4.toArray(model.modelMatrix),modelMatrixBefore,errors:[...errors]};
};
const originalModelUpdate = model.update;
let progress = new EngineeringProgressRenderAdapter(viewer, model, bindings.filter(b=>!referenceIds.has(b.componentId)));
const native = bindings.flatMap(b => b.nodeIndices.flatMap(i => (model as any)._sceneGraph._runtimeNodes[i].runtimePrimitives.map((p:any)=>({primitive:p, command:p.drawCommand.command, shader:p.drawCommand.command.shaderProgram}))));
const idChannels = () => {
  const commands=((viewer.scene as any)._frameState.commandList as any[]).filter(c=>c.shaderProgram?.fragmentShaderSource?.sources?.some((s:string)=>s.includes('u_engineeringProgressParameters')));
  const picks=commands.flatMap(c=>[c.derivedCommands?.picking?.pickCommand,c.derivedCommands?.logDepth?.command?.derivedCommands?.picking?.pickCommand]).filter(Boolean);
  return {visualCommands:commands.length,pickPrograms:picks.length,progressInPick:picks.some(c=>c.shaderProgram.fragmentShaderSource.sources.some((s:string)=>s.includes('u_engineeringProgressParameters')))};
};
const progressRead = () => {const ids=idChannels();return ({...read(),idChannels:ids,progress:progress.getStats(),originalCommandsUnchanged:native.every((n:any)=>n.primitive.drawCommand.command===n.command&&n.command.shaderProgram===n.shader),customShader:model.customShader===undefined,depthCacheEligible:adapter.isStaticDepthCacheEligible()});};
const timedFrames=async(count=10,diagnostics=false)=>{
  const samples:{milliseconds:number;drawCalls:number|null;programSwitches:number|null;uniformCalls:number|null}[]=[];
  let started=0,drawCalls=0,programSwitches=0,uniformCalls=0;let previousProgram:unknown;
  const gl=(context as any)._gl,originals=new Map<string,Function>();
  // Budget samples never replace WebGL methods: 50k draw wrappers per FULL
  // frame materially alter V8/driver cost. Counts belong to a later diagnostic.
  if(diagnostics)for(const key of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced','useProgram','uniform1f','uniform2f','uniform3f','uniform4f','uniform1i','uniformMatrix3fv','uniformMatrix4fv'])if(typeof gl[key]==='function'){
    const original=gl[key];originals.set(key,original);gl[key]=function(...args:unknown[]){if(key.startsWith('draw'))drawCalls++;else if(key==='useProgram'){if(previousProgram!==args[0])programSwitches++;previousProgram=args[0];}else uniformCalls++;return original.apply(this,args);};
  }
  const offBefore=viewer.scene.preUpdate.addEventListener(()=>{started=performance.now();drawCalls=0;programSwitches=0;uniformCalls=0;previousProgram=undefined;});
  const offAfter=viewer.scene.postRender.addEventListener(()=>{context.readPixels({x:0,y:0,width:1,height:1});samples.push({milliseconds:performance.now()-started,drawCalls:diagnostics?drawCalls:null,programSwitches:diagnostics?programSwitches:null,uniformCalls:diagnostics?uniformCalls:null});});
  try{await renderFixtureFrames(viewer.scene,count,()=>errors);return samples;}finally{offBefore();offAfter();for(const [key,original]of originals)gl[key]=original;}
};
const countModels=()=>Array.from({length:viewer.scene.primitives.length},(_,i)=>viewer.scene.primitives.get(i)).filter(p=>p instanceof Model).length;
const renderResources=()=>{const cache=(context as any).shaderCache;const progressPrograms=Object.values(cache._shaders).filter((entry:any)=>entry.shaderProgram.fragmentShaderSource.sources.some((source:string)=>source.includes('u_engineeringProgressParameters'))).map((entry:any)=>({id:entry.shaderProgram.id,references:entry.count,derived:entry.derivedKeywords.length}));return{models:countModels(),shaderPrograms:Object.keys(cache._shaders).length,baseShaderPrograms:cache.numberOfShaders,progressPrograms};};
let hologram:HologramScene|undefined;
const api={
 ...createSharedPixelCheck({viewer,model,adapter,renderer,progress,bindings:bindings.filter(b=>!referenceIds.has(b.componentId)),bytes,chosen,frames,errors,focus}),
  async flowAnimation(){
    await focus(chosen);renderer.setEnabled(true);progress.setStates([{componentId:chosen,status:'inProgress'}]);progress.setAppearance({flowSpeed:5,flowIntensity:1,flowWidth:.22});progress.setEnabled(true);await frames();
    const hash=async()=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(context.readPixels({x:0,y:0,width:viewer.scene.drawingBufferWidth,height:viewer.scene.drawingBufferHeight}))))].map(v=>v.toString(16).padStart(2,'0')).join('');
    const first=await hash();await new Promise(r=>setTimeout(r,400));await frames();const moving=await hash();progress.setAppearance({flowSpeed:0});await frames();const paused=await hash();await new Promise(r=>setTimeout(r,200));await frames();const pausedAgain=await hash();
    progress.setAppearance({flowSpeed:1,flowIntensity:.55,flowWidth:.22});return{first,moving,paused,pausedAgain,errors:[...errors]};
  },
  async idChannelLifecycle(){
    await focus(chosen);renderer.setEnabled(true);const rows=[];
    for(const logDepth of [true,false,true]){
      viewer.scene.logarithmicDepthBuffer=logDepth;progress.setEnabled(false);await frames();
      const idFrame=(viewer.scene as any)._view.sceneFramebuffer.getIdFramebuffer();
      const hash=async()=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array((context as any).readPixels({framebuffer:idFrame,x:0,y:0,width:viewer.scene.drawingBufferWidth,height:viewer.scene.drawingBufferHeight}))))].map(v=>v.toString(16).padStart(2,'0')).join('');
      const nativeHash=await hash();
      for(const status of ['pending','inProgress','completed'] as const){progress.setStates([{componentId:chosen,status}]);progress.setEnabled(true);await frames();rows.push({logDepth,status,nativeHash,idHash:await hash(),...progressRead()});}
    }
    return{rows,errors:[...errors]};
  },
  async mixedCompletedCheck(){
    const other=bindings.find(b=>b.componentId!==chosen&&!referenceIds.has(b.componentId))!;
    adapter.setState(chosen,{visible:true,occlusion:true});renderer.setEnabled(true);progress.setEnabled(false);await frames();
    const digest=async()=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(context.readPixels({x:0,y:0,width:viewer.scene.drawingBufferWidth,height:viewer.scene.drawingBufferHeight}))))].map(v=>v.toString(16).padStart(2,'0')).join('');
    const original=await digest();progress.setStates([{componentId:chosen,status:'completed'},{componentId:other.componentId,status:'inProgress'}]);progress.setEnabled(true);await frames();
    const shared=await digest(),state=progressRead();progress.setStates([{componentId:other.componentId,status:'pending'}]);await frames();return{original,shared,state,errors:[...errors]};
  },
  async alphaMaskCheck(){
    progress.setEnabled(false);await focus(chosen);renderer.setEnabled(true);const rows=[];
    for(const alpha of [.25,.75]){
      const doc=readGlbJson(bytes) as any;doc.materials[0].alphaMode='MASK';doc.materials[0].alphaCutoff=.5;doc.materials[0].pbrMetallicRoughness.baseColorFactor[3]=alpha;
      const json=new TextEncoder().encode(JSON.stringify(doc)),length=Math.ceil(json.length/4)*4,original=new Uint8Array(bytes),binary=original.slice(20+new DataView(bytes).getUint32(12,true));
      const data=new Uint8Array(20+length+binary.length),view=new DataView(data.buffer);view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,data.length,true);view.setUint32(12,length,true);view.setUint32(16,0x4e4f534a,true);data.fill(32,20,20+length);data.set(json,20);data.set(binary,20+length);
      const url=URL.createObjectURL(new Blob([data],{type:'model/gltf-binary'}));let copy:Model|undefined,copyAdapter:EngineeringRenderAdapter|undefined,effect:EngineeringProgressRenderAdapter|undefined,remove:(()=>void)|undefined;
      try{copy=await Model.fromGltfAsync({url,modelMatrix:Matrix4.clone(model.modelMatrix),incrementallyLoadTextures:false});viewer.scene.primitives.add(copy);while(!copy.ready)await frames();copyAdapter=new EngineeringRenderAdapter(viewer,copy,bindings);copyAdapter.applyStates(bindings.map(b=>({...b,visible:b.componentId===chosen,occlusion:b.componentId===chosen})));remove=renderer.add(copyAdapter);model.show=false;effect=new EngineeringProgressRenderAdapter(viewer,copy,bindings);effect.setStates([{componentId:bindings.find(b=>b.componentId!==chosen)!.componentId,status:'inProgress'}]);
        for(const status of ['native','pending','inProgress','completed'] as const){if(status!=='native'){effect.setStates([{componentId:chosen,status}]);effect.setEnabled(true);}await frames();const x=Math.floor(windowPosition!.x),y=Math.floor(viewer.canvas.clientHeight-windowPosition!.y);rows.push({alpha,status,pick:copyAdapter.componentIdFromPick(viewer.scene.pick(windowPosition!)),depth:renderer.readDepthPixel(x,y),independent:renderer.readDetectionPixel(x,y),error:effect.getStats().error});}
      }finally{effect?.dispose();remove?.();copyAdapter?.dispose();if(copy&&!copy.isDestroyed())viewer.scene.primitives.remove(copy);URL.revokeObjectURL(url);model.show=true;await frames();}
    }return{rows,errors:[...errors],sourceHash};
  },
  async hologramCheck(){
    progress.setEnabled(false);const structure=parseEngineeringStructure(await(await fetch('/__engineering_real/'+unit+'.structure.json')).json(),catalog,unit);
    const raw=readGlbJson(bytes),checked=createEngineeringModelBindings(catalog,raw,{unitId:unit});
    const geometry=measureHologramGeometry(bytes,raw,checked,sourceHash),before=countModels();
    hologram=await HologramScene.load(viewer,model,{bytes,structure,bindings:checked,geometry},new AbortController().signal);
    const originalMatrix=Matrix4.toArray(model.modelMatrix),first=geometry.components.get(chosen)!;
    // Read the real submitted GPU transform, including animated copy nodes, without relaxing the original projection reader's static-model guard.
    const worldVertex=async(m:Model)=>{const nodeIndex=bindings.find(b=>b.componentId===chosen)!.nodeIndices[0],g=raw as any;
      const accessor=g.accessors[g.meshes[g.nodes[nodeIndex].mesh].primitives[0].attributes.POSITION],buffer=g.bufferViews[accessor.bufferView];
      const data=new DataView(bytes),offset=28+data.getUint32(12,true)+(buffer.byteOffset??0)+(accessor.byteOffset??0);
      const local=new Cartesian3(data.getFloat32(offset,true),data.getFloat32(offset+4,true),data.getFloat32(offset+8,true));
      return Matrix4.multiplyByPoint((m as any)._sceneGraph._runtimeNodes[nodeIndex].runtimePrimitives[0].drawCommand.command.modelMatrix,local,new Cartesian3());};
    const base=defaultHologramDisplay();hologram.setDisplay(base);await frames();const original=await worldVertex(model),overlay=await worldVertex(hologram.copy),origin=hologram.worldPosition(chosen,first.center);
    hologram.setDisplay({...base,mode:'exploded',level:'component',componentId:chosen,distance:5,direction:[0,0,1]});await frames();const exploded=await worldVertex(hologram.copy),offset=hologram.worldPosition(chosen,first.center);
    const value={...automaticAnnotation(first.measurements[0]),unit:'mm' as const};hologram.setAnnotations([{componentId:chosen,key:'axisX',value}]);await frames();
    const label=hologram.annotations.entities.values[0].label!.text!.getValue(viewer.clock.currentTime);
    const originalAfterExplosion=Matrix4.toArray(model.modelMatrix);hologram.setDisplay(base);await frames();const restored=await worldVertex(hologram.copy);
    return{before,withCopy:countModels(),physicalCount:geometry.components.size,vertexCount:geometry.vertexCount,overlayError:Cartesian3.distance(original,overlay),explodedDistance:Cartesian3.distance(overlay,exploded),annotationDistance:Cartesian3.distance(origin,offset),restoredError:Cartesian3.distance(original,restored),originalMatrix,originalAfterExplosion,dimensions:first.measurements,label,annotations:hologram.annotations.entities.values.length,errors:[...errors]};
  },
  async hologramDispose(){hologram!.dispose();await frames();return{count:countModels(),destroyed:hologram!.copy.isDestroyed(),originalMatrix:Matrix4.toArray(model.modelMatrix),errors:[...errors]};},
  async progressState(status:EngineeringProgressStatus,visible=true,occlusion=true){ adapter.setState(chosen,{visible,occlusion});renderer.setEnabled(true);progress.setStates([{componentId:chosen,status}]);progress.setEnabled(true);await frames();return progressRead(); },
  async progressOff(){progress.setEnabled(false);await frames();return progressRead();},
  async progressRead(){await frames();return progressRead();},
  async progressIntensity(value:number){progress.setAppearance({flowIntensity:value});await frames();return progressRead();},
  async progressLifecycle(){
    const nativeBefore=model.customShader;const a=progress.suspend(),b=progress.suspend();progress.setStates([{componentId:chosen,status:'completed'}]);await frames();const suspended=progressRead();a();await frames();const nested=progressRead();b();await frames();const resumed=progressRead();
    progress.setStates([{componentId:chosen,status:'inProgress'}]);model.color=Color.WHITE.withAlpha(.8);await frames();const rebuilt=progressRead();model.color=Color.WHITE;await frames();const restored=progressRead();
    return {suspended,nested,resumed,rebuilt,restored,customShaderUnchanged:model.customShader===nativeBefore};
  },
  async projectionInvariant(){
    const signatures=[],projections=[];for(const status of ['pending','inProgress','completed'] as const){progress.setStates([{componentId:chosen,status}]);progress.setEnabled(true);await frames();const geometry=await readRuntimeModelGeometry(model,{allowedNodeIndices:bindings.find(b=>b.componentId===chosen)!.nodeIndices});const projected=await projectEngineeringTriangles(geometry.worldFromLocal,[{id:chosen,primitives:geometry.primitives.map(p=>({positions:p.positions,indices:p.indices,transform:Matrix4.toArray(Matrix4.IDENTITY)}))}]);projections.push({triangleCount:projected.triangleCount,footprints:JSON.stringify(projected.footprints)});const packed=JSON.stringify({world:geometry.worldFromLocal,primitives:geometry.primitives.map(p=>({positions:[...p.positions],indices:[...p.indices]}))});signatures.push([...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(packed)))].map(v=>v.toString(16).padStart(2,'0')).join(''));}return{signatures,projections,errors:[...errors]};
  },
  async progressPerformance(){
    cameraAt(fullSphere);adapter.setSelection([]);adapter.applyStates(bindings.map(binding=>({...binding,visible:!referenceIds.has(binding.componentId),occlusion:!referenceIds.has(binding.componentId)})));renderer.setEnabled(true);
    const physical=bindings.filter(b=>!referenceIds.has(b.componentId));
    const states=physical.map((b,i)=>({componentId:b.componentId,status:(i%3===0?'pending':i%3===1?'inProgress':'completed') as EngineeringProgressStatus}));
    const sampleCount=unit==='FULL'?30:200,warmupFrames=30;
    const gl=(context as any)._gl,glKeys=['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced','useProgram','uniform1f','uniform2f','uniform3f','uniform4f','uniform1i','uniformMatrix3fv','uniformMatrix4fv'];
    const nativeMethods=glKeys.map(key=>gl[key]);
    const noHooks=()=>glKeys.every((key,i)=>gl[key]===nativeMethods[i]);
    const configure=(mode:string)=>{
      if(mode==='native-after-dispose'){progress.dispose();return;}
      if(progress.getStats().disposed)progress=new EngineeringProgressRenderAdapter(viewer,model,physical);
      progress.setStates(mode==='all-flow'?physical.map(b=>({componentId:b.componentId,status:'inProgress'})):states);
      progress.setAppearance({flowSpeed:0});progress.setEnabled(mode!=='disabled');
    };
    progress.dispose();for(let i=0;i<2;i++)await renderFixtureFrames(viewer.scene,30,()=>errors);
    const sequence=['native-after-dispose','disabled','mixed','native-after-dispose','disabled','mixed','native-after-dispose','disabled','mixed','native-after-dispose','all-flow'];
    const runs=[],diagnostics=[];
    for(const mode of sequence){
      configure(mode);await renderFixtureFrames(viewer.scene,warmupFrames,()=>errors);
      const hooksBefore=noHooks(),begin=performance.now(),samples=await timedFrames(sampleCount);
      runs.push({mode,enabled:mode==='mixed'||mode==='all-flow',milliseconds:performance.now()-begin,frames:sampleCount,samples,glMethodsUnmodified:hooksBefore&&noHooks(),nativeUpdateRestored:model.update===originalModelUpdate,depth:renderer.getStats(),progress:progress.getStats(),heapBytes:(performance as any).memory?.usedJSHeapSize,resources:renderResources()});
    }
    // Instrumentation runs only after ALL budget samples. Replacing GL methods
    // cannot deoptimize a subsequent budget segment or contaminate its timing.
    for(const mode of ['native-after-dispose','disabled','mixed','all-flow']){
      configure(mode);await renderFixtureFrames(viewer.scene,warmupFrames,()=>errors);
      diagnostics.push({mode,enabled:mode==='mixed'||mode==='all-flow',samples:await timedFrames(10,true),depth:renderer.getStats(),progress:progress.getStats()});
    }
    progress.dispose();await frames();progress=new EngineeringProgressRenderAdapter(viewer,model,physical);
    return{protocol:{version:2,realTimeShadowsEnabled:viewer.scene.shadowMap.enabled,independentEngineeringOcclusion:true,initialNativeWarmupFrames:60,warmupFrames,sampleCount,sequence,budgetGlHooks:false,diagnosticsAfterBudget:true,physicalCount:physical.length,referenceCount:referenceIds.size},runs,diagnostics,errors:[...errors]};
  },
  async disposeProgress(){progress.dispose();await frames();return {restoredUpdate:!Object.hasOwn(model,'update'),customShader:model.customShader===undefined,stats:progress.getStats(),errors:[...errors]};},

  async state(visible:boolean,occlusion:boolean){adapter.setState(chosen,{visible,occlusion});renderer.setEnabled(true);await frames();return read();},
  async all(occlusion:boolean){const start=performance.now();adapter.applyStates(bindings.map(binding=>({...binding,visible:false,occlusion:occlusion&&!referenceIds.has(binding.componentId)})));timings.allStateApplyMilliseconds=performance.now()-start;renderer.setEnabled(true);await frames();return read();},
  async focus(id:string){await focus(id);renderer.setEnabled(true);await frames();return read();},
  async wholeLine(visible:boolean,occlusion:boolean){cameraAt(fullSphere);const start=performance.now();adapter.applyStates(bindings.map(binding=>({...binding,visible:visible&&!referenceIds.has(binding.componentId),occlusion:occlusion&&!referenceIds.has(binding.componentId)})));timings.wholeLineStateApplyMilliseconds=performance.now()-start;
    renderer.setDetectionPlane({center:Cartesian3.add(fullSphere.center,Cartesian3.multiplyByScalar(normal,fullSphere.radius*1.5,new Cartesian3()),new Cartesian3()),normal,width:fullSphere.radius*4,height:fullSphere.radius*4,color:new Color(1,.45,0,1)});
    renderer.setEnabled(true);await frames();const begin=performance.now();await frames();timings.wholeLineFiveFramesMilliseconds=performance.now()-begin;return {stats:renderer.getStats(),timings:{...timings},physicalCount:bindings.length-referenceIds.size,errors:[...errors]};},
  async selection(){adapter.applyStates(bindings.map(binding=>({...binding,visible:binding.componentId===chosen,occlusion:false})));renderer.setEnabled(false);adapter.setSelection([chosen]);await frames();return {count:bindings.length,errors:[...errors]};},
  async performanceComparison(){
    cameraAt(fullSphere);adapter.setSelection([]);adapter.applyStates(bindings.map(binding=>({...binding,visible:!referenceIds.has(binding.componentId),occlusion:!referenceIds.has(binding.componentId)})));
    renderer.setDetectionPlane({center:Cartesian3.add(fullSphere.center,Cartesian3.multiplyByScalar(normal,fullSphere.radius*1.5,new Cartesian3()),new Cartesian3()),normal,width:fullSphere.radius*4,height:fullSphere.radius*4,color:new Color(1,.45,0,1)});
    const runs:{mode:string;milliseconds:number;frames:number;stats:ReturnType<typeof renderer.getStats>}[]=[];
    for(const mode of ['disabled','enabled','disabled','enabled','disabled','enabled']){
      renderer.setEnabled(mode==='enabled');await frames();const started=performance.now();await renderFixtureFrames(viewer.scene,10,()=>errors);
      runs.push({mode,milliseconds:performance.now()-started,frames:10,stats:renderer.getStats()});
    }
    renderer.dispose();adapter.dispose();await frames();
    for(let i=0;i<3;i++){const started=performance.now();await renderFixtureFrames(viewer.scene,10,()=>errors);runs.push({mode:'native-after-dispose',milliseconds:performance.now()-started,frames:10,stats:renderer.getStats()});}
    return {runs,errors:[...errors],restored:bindings.every(binding=>model.getNode(binding.componentId).show===!referenceIds.has(binding.componentId)),modelMatrix:Matrix4.toArray(model.modelMatrix),modelMatrixBefore};
  },
  async dispose(){renderer.dispose();adapter.dispose();await frames();return {restored:bindings.every(binding=>model.getNode(binding.componentId).show===!referenceIds.has(binding.componentId)),errors:[...errors]};},
};
(window as unknown as {engineeringProgressFixture:typeof api}).engineeringProgressFixture=api;
