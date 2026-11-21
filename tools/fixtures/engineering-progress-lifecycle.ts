import { createSharedAppearanceCheck } from './engineering-progress-shared-appearance';
import { createSharedAsyncTextureCheck } from './engineering-progress-shared-async';
import { Cartesian2, Cartesian3, Color, EllipsoidTerrainProvider, Matrix4, Model, Transforms, Viewer } from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { EngineeringRenderAdapter } from '../../src/engineeringComponents/renderAdapter';
import { EngineeringOcclusionRenderer } from '../../src/engineeringComponents/occlusion';
import { EngineeringProgressRenderAdapter } from '../../src/engineeringComponents/progressRenderAdapter';
import { readGlbJson, parseEngineeringCatalog, createEngineeringModelBindings } from '../../src/engineeringComponents/catalog';
import { renderFixtureFrames } from './render-fixture-frames';
import { createLifecycleChecks } from './engineering-progress-lifecycle-checks';
import { createAsyncTextureCheck } from './engineering-progress-async-texture';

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
const progress = new EngineeringProgressRenderAdapter(viewer,model,bindings);
let asyncTexture:ReturnType<typeof createAsyncTextureCheck>|undefined;
let sharedAsync:ReturnType<typeof createSharedAsyncTextureCheck>|undefined;
const api={
 ...createSharedAppearanceCheck({viewer,model,adapter,renderer,progress,bindings,bytes,chosen,frames,errors,focus}),
 async sharedAsyncTextureStart(){await focus(chosen);sharedAsync=createSharedAsyncTextureCheck({viewer,original:model,originalProgress:progress,bindings,bytes,chosen,renderer,windowPosition:windowPosition!,frames,errors});return sharedAsync.start();},
 async sharedAsyncTextureBefore(){return sharedAsync!.before();},
 async sharedAsyncTextureAfter(){return sharedAsync!.after();},
 async sharedAsyncTextureDispose(){return sharedAsync?.dispose();},
 ...createLifecycleChecks({viewer,model,adapter,renderer,progress,bindings,bytes,chosen,frames,errors,focus}),
 async asyncTextureStart(){await focus(chosen);asyncTexture=createAsyncTextureCheck({viewer,original:model,originalProgress:progress,bindings,bytes,chosen,renderer,windowPosition:windowPosition!,frames,errors});return asyncTexture.start();},
 async asyncTextureBefore(){return asyncTexture!.before();},
 async asyncTextureAfter(){return asyncTexture!.after();},
 async asyncTextureDispose(){return asyncTexture?.dispose();},
 async disposeProgress(){progress.dispose();await frames();return{restoredUpdate:!Object.hasOwn(model,'update'),customShader:model.customShader===undefined,stats:progress.getStats(),errors:[...errors]};},
};
(window as unknown as {engineeringProgressFixture:typeof api}).engineeringProgressFixture=api;
