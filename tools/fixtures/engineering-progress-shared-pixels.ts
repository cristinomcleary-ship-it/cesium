import { ensureSharedCamera } from './engineering-progress-shared-camera';
import * as Cesium from 'cesium';
import { BoundingSphere, Cartesian3, Color, Matrix4, Model, PostProcessStage } from 'cesium';
import { EngineeringProgressRenderAdapter } from '../../src/engineeringComponents/progressRenderAdapter';
import { EngineeringRenderAdapter } from '../../src/engineeringComponents/renderAdapter';
import { readGlbJson } from '../../src/engineeringComponents/catalog';

export function createSharedPixelCheck(ctx:any) {
 const {viewer,model,adapter,renderer,progress,bindings,bytes,chosen,frames,errors,focus}=ctx;
 const scene=viewer.scene,context=(scene as any).context;
 const digest=async(data:Uint8Array)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(v=>v.toString(16).padStart(2,'0')).join('');
 const commands=(target:any,id:string)=>{const nodes=target._sceneGraph._runtimeNodes,out:any[]=[];const visit=(index:number)=>{const n=nodes[index];out.push(...n.runtimePrimitives.map((p:any)=>p.drawCommand.command));n.children.forEach(visit);};bindings.find((b:any)=>b.componentId===id).nodeIndices.forEach(visit);return out;};
 const pack=(kind:string,alpha:number)=>{const document=readGlbJson(bytes) as any;for(const material of document.materials){material.alphaMode=kind;material.alphaCutoff=.5;material.pbrMetallicRoughness??={};material.pbrMetallicRoughness.baseColorFactor??=[1,1,1,1];material.pbrMetallicRoughness.baseColorFactor[3]=alpha;}
  const text=new TextEncoder().encode(JSON.stringify(document)),length=Math.ceil(text.length/4)*4,bin=new Uint8Array(bytes).slice(20+new DataView(bytes).getUint32(12,true)),data=new Uint8Array(20+length+bin.length),view=new DataView(data.buffer);
  view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,data.length,true);view.setUint32(12,length,true);view.setUint32(16,0x4e4f534a,true);data.fill(32,20,20+length);data.set(text,20);data.set(bin,20+length);return data;};
 return {async sharedCompletedPixels(){
  progress.setEnabled(false);await focus(chosen);
  const sourcePrograms=new Set(commands(model,chosen).map(c=>c.shaderProgram)),center=adapter.getComponentBounds(chosen)!;
  const candidates=bindings.filter((b:any)=>b.componentId!==chosen&&commands(model,b.componentId).some(c=>sourcePrograms.has(c.shaderProgram))).map((b:any)=>({id:b.componentId,distance:Cartesian3.distance(center.center,adapter.getComponentBounds(b.componentId)!.center)})).sort((a:any,b:any)=>a.distance-b.distance);
  if(!candidates.length)throw Error('A real pair sharing an original source program is required');const flowId=candidates[0].id;
  const union=BoundingSphere.union(center,adapter.getComponentBounds(flowId)!,new BoundingSphere()),direction=Cartesian3.clone(viewer.camera.directionWC),up=Cartesian3.clone(viewer.camera.upWC);
  viewer.camera.setView({destination:Cartesian3.subtract(union.center,Cartesian3.multiplyByScalar(direction,Math.max(15,union.radius*3.5),new Cartesian3()),new Cartesian3()),orientation:{direction,up}});
  const idStage=scene.postProcessStages.add(new PostProcessStage({name:'shared-completed-exact-id',fragmentShader:'uniform sampler2D colorTexture; in vec2 v_textureCoordinates; void main(){out_FragColor=texture(colorTexture,v_textureCoordinates);}'}));idStage.selected=[];
  const variants:any[]=[];
  const cases=bindings.length>1000?[{name:'original-read-only'}]:[{name:'original-read-only'},{name:'synthetic-MASK-below',kind:'MASK',alpha:.25},{name:'synthetic-MASK-above',kind:'MASK',alpha:.75},{name:'synthetic-BLEND',kind:'BLEND',alpha:.35}];
  try {for(const variant of cases){
    let target=model,display=adapter,effect=progress,remove:(()=>void)|undefined,url:string|undefined;
    if(variant.kind){url=URL.createObjectURL(new Blob([pack(variant.kind,variant.alpha!)],{type:'model/gltf-binary'}));target=await Model.fromGltfAsync({url,modelMatrix:Matrix4.clone(model.modelMatrix),incrementallyLoadTextures:false});scene.primitives.add(target);while(!target.ready)await frames();display=new EngineeringRenderAdapter(viewer,target,bindings);remove=renderer.add(display);effect=new EngineeringProgressRenderAdapter(viewer,target,bindings);model.show=false;await frames();}
    const nativeCommands=commands(target,chosen),flowCommands=commands(target,flowId),source=nativeCommands.find(c=>flowCommands.some(f=>f.shaderProgram===c.shaderProgram)),flowSource=flowCommands.find(c=>c.shaderProgram===source?.shaderProgram);
    if(!source||!flowSource)throw Error('Material variant lost the verified shared source shader');const originalProgram=source.shaderProgram,originalUniformMap=source.uniformMap;
    const width=scene.drawingBufferWidth,height=scene.drawingBufferHeight;
    const targetColors=(id:string)=>(target as any)._pickIds.filter((p:any)=>display.componentIdFromPick(p.object)===id).map((p:any)=>[p.color.red,p.color.green,p.color.blue,p.color.alpha].map(Color.floatToByte));
    const completedColors=targetColors(chosen),flowColors=targetColors(flowId);
    const idPixels=()=>context.readPixels({framebuffer:(scene as any)._view.sceneFramebuffer.getIdFramebuffer(),x:0,y:0,width,height}) as Uint8Array;
    const matches=(ids:Uint8Array,index:number,colors:number[][])=>colors.some(c=>c.every((v,j)=>ids[index*4+j]===v));
    let roi:Uint8Array|undefined,flowRoi:Uint8Array|undefined;
    const snapshot=async(status:string)=>{
      const ids=idPixels(),colors=context.readPixels({x:0,y:0,width,height}) as Uint8Array;
      if(!roi){roi=new Uint8Array(width*height);flowRoi=new Uint8Array(width*height);for(let y=4;y<height-4;y++)for(let x=4;x<width-4;x++){const index=y*width+x;for(const [mask,pickColors] of [[roi,completedColors],[flowRoi,flowColors]] as const){let inside=true;for(const dy of [-4,0,4])for(const dx of [-4,0,4])inside&&=matches(ids,index+dy*width+dx,pickColors);if(inside)mask[index]=1;}}}
      const select=(mask:Uint8Array)=>{const selected:number[]=[];for(let i=0;i<mask.length;i++)if(mask[i])selected.push(...colors.subarray(i*4,i*4+4));return new Uint8Array(selected);};
      const complete=select(roi!),flow=select(flowRoi!),visual=(scene as any)._frameState.commandList.find((c:any)=>c.vertexArray===source.vertexArray),flowVisual=(scene as any)._frameState.commandList.find((c:any)=>c.vertexArray===flowSource.vertexArray);
      const first=roi!.findIndex(v=>v===1),x=first%width,y=Math.floor(first/width);
      const rawGlobal=visual?.uniformMap.u_engineeringProgressParameters?.(),rawFlowGlobal=flowVisual?.uniformMap.u_engineeringProgressParameters?.();
      const rawUniforms={status:visual?.uniformMap.u_engineeringProgressStatus?.(),flowStatus:flowVisual?.uniformMap.u_engineeringProgressStatus?.(),global:rawGlobal?{x:rawGlobal.x,y:rawGlobal.y,z:rawGlobal.z,w:rawGlobal.w}:null,globalShared:!!rawGlobal&&rawGlobal===rawFlowGlobal,sourceHasProgress:Object.hasOwn(source.uniformMap,'u_engineeringProgressParameters')||Object.hasOwn(source.uniformMap,'u_engineeringProgressStatus')};
      return{status,rawUniforms,idHash:await digest(ids),colorHash:await digest(colors),completedHash:await digest(complete),completedPixels:complete.length/4,flowHash:await digest(flow),flowPixels:flow.length/4,progress:effect.getStats(),parameter:visual?.uniformMap.u_engineeringProgressStatus?.(),sharedShader:visual?.shaderProgram===flowVisual?.shaderProgram,ownCompleted:visual!==source,nativeFields:visual&&['pass','renderState','vertexArray','count','offset','instanceCount','modelMatrix'].every(key=>visual[key]===source[key]),nativeSourceUnchanged:commands(target,chosen).includes(source)&&source.shaderProgram===originalProgram&&source.uniformMap===originalUniformMap,depth:first<0?null:renderer.readDepthPixel(x,y),independent:first<0?null:renderer.readDetectionPixel(x,y),errors:[...errors]};
    };
    try {
      display.applyStates(bindings.map((b:any)=>({...b,visible:b.componentId===chosen||b.componentId===flowId,occlusion:b.componentId===chosen||b.componentId===flowId})));renderer.setEnabled(true);if(variant.name==='original-read-only')await ensureSharedCamera({viewer,target,display,chosen,flowId,frames});effect.setEffectComponentIds(undefined);effect.setStates(bindings.map((b:any)=>({componentId:b.componentId,status:'completed'})));effect.setAppearance({flowSpeed:0,flowIntensity:.8});effect.setEnabled(false);await frames();
      display.setState(flowId,{visible:false,occlusion:true});await frames();const completedOnly=idPixels();
      display.setState(chosen,{visible:false,occlusion:true});display.setState(flowId,{visible:true,occlusion:true});await frames();const flowOnly=idPixels();
      display.setState(chosen,{visible:true,occlusion:true});await frames();
      roi=new Uint8Array(width*height);flowRoi=new Uint8Array(width*height);
      for(let y=4;y<height-4;y++)for(let x=4;x<width-4;x++){const index=y*width+x;let complete=true,flow=true;for(const dy of [-4,0,4])for(const dx of [-4,0,4]){const i=index+dy*width+dx;complete&&=matches(completedOnly,i,completedColors)&&!matches(flowOnly,i,flowColors);flow&&=matches(flowOnly,i,flowColors)&&!matches(completedOnly,i,completedColors);}if(complete)roi[index]=1;if(flow)flowRoi[index]=1;}
      const native=await snapshot('native'),rows=[];
      effect.setStates([{componentId:flowId,status:'inProgress'}]);effect.setEnabled(true);
      for(const status of ['completed','pending','completed','inProgress','completed'] as const){effect.setStates([{componentId:chosen,status}]);await frames();rows.push(await snapshot(status));}
      effect.setEffectComponentIds(new Set([chosen]));await frames();const scoped=await snapshot('flow-outside-scope');effect.setEffectComponentIds(undefined);effect.setStates([{componentId:flowId,status:'completed'}]);await frames();const allCompleted=await snapshot('all-completed');effect.setEnabled(false);await frames();const off=await snapshot('off');
      variants.push({variant:variant.name,chosen,flowId,native,rows,scoped,allCompleted,off});
    }finally{effect.setEnabled(false);if(target!==model){effect.dispose();remove?.();display.dispose();scene.primitives.remove(target);URL.revokeObjectURL(url!);model.show=true;await frames();}}
  }}finally{scene.postProcessStages.remove(idStage);progress.setStates(bindings.map((b:any)=>({componentId:b.componentId,status:'pending'})));progress.setEffectComponentIds(undefined);await focus(chosen);renderer.setEnabled(true);await frames();}
  return{variants,errors:[...errors]};
 }};
}
