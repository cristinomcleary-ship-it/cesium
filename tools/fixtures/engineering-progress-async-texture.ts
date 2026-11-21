import { Matrix4, Model, type Cartesian2, type Viewer } from 'cesium';
import { EngineeringProgressRenderAdapter } from '../../src/engineeringComponents/progressRenderAdapter';
import { EngineeringRenderAdapter, type EngineeringNodeBinding } from '../../src/engineeringComponents/renderAdapter';
import { EngineeringOcclusionRenderer } from '../../src/engineeringComponents/occlusion';
import { readGlbJson } from '../../src/engineeringComponents/catalog';

/** Real A001 geometry and its original PNG; only the image transport changes.
 * Playwright holds that image request until the pre-texture assertions finish. */
export function createAsyncTextureCheck(input: {
  viewer: Viewer; original: Model; originalProgress: EngineeringProgressRenderAdapter;
  bindings: readonly EngineeringNodeBinding[]; bytes: ArrayBuffer; chosen: string;
  renderer: EngineeringOcclusionRenderer; windowPosition: Cartesian2;
  frames: () => Promise<void>; errors: readonly string[];
}) {
  const {viewer,original,originalProgress,bindings,bytes,chosen,renderer,windowPosition,frames,errors}=input;
  const context=(viewer.scene as any).context;
  let copy:Model|undefined,adapter:EngineeringRenderAdapter|undefined,effect:EngineeringProgressRenderAdapter|undefined,remove:(()=>void)|undefined,url:string|undefined;
  let texturesReady=false,readyEventCount=0,beforeNativeHash:string|undefined,beforeBindings=0;
  const pixelHash=async()=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(context.readPixels({x:0,y:0,width:viewer.scene.drawingBufferWidth,height:viewer.scene.drawingBufferHeight}))))).map(v=>v.toString(16).padStart(2,'0')).join('');
  const read=async()=>{
    const x=Math.floor(windowPosition.x*viewer.scene.drawingBufferWidth/viewer.canvas.clientWidth),y=Math.floor((viewer.canvas.clientHeight-windowPosition.y)*viewer.scene.drawingBufferHeight/viewer.canvas.clientHeight);
    return {hash:await pixelHash(),texturesReady,readyEventCount,progress:effect!.getStats(),pick:adapter!.componentIdFromPick(viewer.scene.pick(windowPosition)),depth:renderer.readDepthPixel(x,y),independent:renderer.readDetectionPixel(x,y),depthCacheEligible:adapter!.isStaticDepthCacheEligible(),depthStats:renderer.getStats(),errors:[...errors]};
  };
  const state=async(status:'native'|'pending'|'inProgress'|'completed')=>{
    effect!.setEnabled(status!=='native');if(status!=='native')effect!.setStates([{componentId:chosen,status}]);await frames();return {status,...await read()};
  };
  return {
    async start(){
      originalProgress.setEnabled(false);const document=readGlbJson(bytes) as any;
      if(document.images.length!==1||document.images[0].bufferView===undefined)throw Error('Fixture requires the verified original single embedded PNG');
      if(document.meshes.some((mesh:any)=>mesh.primitives.some((primitive:any)=>primitive.attributes.NORMAL!==undefined)))throw Error('Verified A001 no-NORMAL geometry changed');
      // Preserve every node, accessor, primitive, material and original BIN byte.
      document.images[0]={uri:location.origin+'/__engineering_delayed_texture/A001.png'};
      const json=new TextEncoder().encode(JSON.stringify(document)),length=Math.ceil(json.length/4)*4,source=new Uint8Array(bytes),binary=source.slice(20+new DataView(bytes).getUint32(12,true));
      const data=new Uint8Array(20+length+binary.length),view=new DataView(data.buffer);view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,data.length,true);view.setUint32(12,length,true);view.setUint32(16,0x4e4f534a,true);data.fill(32,20,20+length);data.set(json,20);data.set(binary,20+length);
      url=URL.createObjectURL(new Blob([data],{type:'model/gltf-binary'}));
      copy=await Model.fromGltfAsync({url,modelMatrix:Matrix4.clone(original.modelMatrix),incrementallyLoadTextures:true});
      copy.texturesReadyEvent.addEventListener(()=>{texturesReady=true;readyEventCount++;});viewer.scene.primitives.add(copy);while(!copy.ready)await frames();
      adapter=new EngineeringRenderAdapter(viewer,copy,bindings);adapter.applyStates(bindings.map(binding=>({...binding,visible:binding.componentId===chosen,occlusion:binding.componentId===chosen})));remove=renderer.add(adapter);original.show=false;
      effect=new EngineeringProgressRenderAdapter(viewer,copy,bindings);effect.setAppearance({flowSpeed:0});effect.setStates(bindings.map(binding=>({componentId:binding.componentId,status:'completed'})));renderer.setEnabled(true);await frames();
      return {ready:copy.ready,texturesReady,incremental:copy.incrementallyLoadTextures,hasNormals:false,originalBinaryPreserved:binary.every((value,index)=>data[20+length+index]===value),matrixUnchanged:Matrix4.equals(copy.modelMatrix,original.modelMatrix)};
    },
    async before(){
      const rows=[];for(const status of ['native','pending','completed','inProgress'] as const)rows.push(await state(status));
      beforeNativeHash=rows[0].hash;beforeBindings=effect!.getStats().bindingsRebuilt;
      return {rows,beforeBindings,errors:[...errors]};
    },
    async after(){
      const start=performance.now();while(!texturesReady){if(performance.now()-start>15000)throw Error('Delayed original texture never became ready');await frames();}await frames();
      const stillEnabled=await read();const rows=[];for(const status of ['native','pending','inProgress','completed','native'] as const)rows.push(await state(status));
      return {stillEnabled,rows,beforeNativeHash,beforeBindings,readyEventCount,errors:[...errors]};
    },
    async dispose(){
      effect?.dispose();remove?.();adapter?.dispose();if(copy&&!copy.isDestroyed())viewer.scene.primitives.remove(copy);if(url)URL.revokeObjectURL(url);original.show=true;await frames();
      return {disposed:effect?.getStats().disposed,errors:[...errors]};
    },
  };
}
