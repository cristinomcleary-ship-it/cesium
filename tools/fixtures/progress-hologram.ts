import { createHologramProgressProbe } from './hologram-progress-probe';
import { BoundingSphere, Cartesian3, Color, HeadingPitchRange, Model, Transforms, Viewer } from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { EngineeringComponentsController, type EngineeringContext, type EngineeringInstance } from '../../src/engineeringComponents/controller';
import { ConstructionProgressController } from '../../src/constructionProgress/controller';
import { EngineeringHologramController } from '../../src/engineeringHologram/controller';
import { SceneEffectsCoordinator } from '../../src/sceneEffectsCoordinator';
(window as Window & { CESIUM_BASE_URL?: string }).CESIUM_BASE_URL='/__engineering_business_cesium/';
const viewer=new Viewer('viewer',{baseLayer:false,globe:false,skyBox:false,skyAtmosphere:false,animation:false,timeline:false,baseLayerPicker:false,navigationHelpButton:false,geocoder:false,homeButton:false,fullscreenButton:false,sceneModePicker:false,infoBox:false,selectionIndicator:false,scene3DOnly:true,requestRenderMode:false,contextOptions:{webgl:{antialias:true,preserveDrawingBuffer:true}}});
viewer.scene.backgroundColor=Color.fromCssColorString('#142332');viewer.scene.highDynamicRange=false;
const errors:string[]=[],messages:unknown[]=[],instances=new Map<string,EngineeringInstance>(),sourceMatrices=new Map<string,string>();
let context:EngineeringContext|null={projectId:'safety:project',actorId:'local-owner'};
viewer.scene.renderError.addEventListener((_scene,error)=>errors.push(String(error?.stack??error)));
const toast=(message:string,error=false)=>messages.push({message,error});
const engineering=new EngineeringComponentsController({viewer,getInstances:()=>[...instances.values()],getContext:()=>context,canPick:()=>true,beginInteractionSession:()=>()=>{},toast});
let hologram:EngineeringHologramController;
const progress=new ConstructionProgressController({viewer,engineering,toast,openEngineering:()=>{progress.panel.close();engineering.open();},openHologram:()=>{progress.panel.close();void hologram.open();},changed:()=>hologram?.synchronize()});
hologram=new EngineeringHologramController({viewer,getBinding:()=>progress.businessContext,toast});
const coordinator=new SceneEffectsCoordinator();coordinator.register('engineering',()=>engineering.suspendExternalSceneEffects());coordinator.register('progress',()=>progress.suspendExternalSceneEffects());coordinator.register('hologram',()=>hologram.suspendExternalSceneEffects());
const frames=(count=3)=>new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{stop();reject(new Error('Render timeout: '+errors.join('\n')));},30000);const stop=viewer.scene.postRender.addEventListener(()=>{if(--count<=0){stop();clearTimeout(timer);resolve();}else viewer.scene.requestRender();});viewer.scene.requestRender();});
async function load(unit:string){
 const id='fixture-'+unit;let instance=instances.get(id);
 if(!instance){const url=`/__library/files/${id}/data/model.glb`;const model=await Model.fromGltfAsync({url,modelMatrix:Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(121,31,100)),allowPicking:true,incrementallyLoadTextures:false,minimumPixelSize:0});viewer.scene.primitives.add(model);instance={id,name:unit,model,url,visible:true};instances.set(id,instance);while(!model.ready)await frames(1);sourceMatrices.set(id,JSON.stringify(Array.from(model.modelMatrix)));}
 engineering.synchronize();await engineering.connect(id);await focus();progress.open();await frames();return stats();
}
async function remove(unit:string){const id='fixture-'+unit,instance=instances.get(id);if(!instance)throw Error('No instance');instances.delete(id);sourceMatrices.delete(id);viewer.scene.primitives.remove(instance.model);await frames();engineering.synchronize();progress.synchronize();hologram.synchronize();return stats();}
async function focus(id?:string){const binding=engineering.businessBinding;if(!binding)throw Error('No binding');let sphere=BoundingSphere.clone(binding.instance.model.boundingSphere);
 if(id){const mapping=binding.bindings.find(item=>item.componentId===id);let result:BoundingSphere|undefined;for(const index of mapping?.nodeIndices??[])for(const primitive of (binding.instance.model as any)._sceneGraph._runtimeNodes[index]?.runtimePrimitives??[]){const bound=primitive.drawCommand?.command.boundingVolume;if(bound)result=result?BoundingSphere.union(result,bound,result):BoundingSphere.clone(bound);}if(result)sphere=result;}
 viewer.camera.flyToBoundingSphere(sphere,{duration:0,offset:new HeadingPitchRange(.4,-.55,Math.max(8,sphere.radius*3.2))});await frames();}
function stats(){const gl=(viewer.scene as any).context._gl,info=gl.getExtension('WEBGL_debug_renderer_info');return {bound:engineering.activeInstanceId,scope:progress.currentState?.scope,counts:progress.currentState?.counts,snapshot:progress.historicalState,history:progress.isHistory,render:progress.renderStats,originalMatricesUnchanged:[...instances].every(([id,instance])=>sourceMatrices.get(id)===JSON.stringify(Array.from(instance.model.modelMatrix))),primitives:viewer.scene.primitives.length,entityCount:viewer.entities.values.length,dataSources:viewer.dataSources.length,errors:[...errors],messages:[...messages],renderer:info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)};}
for(const button of document.querySelectorAll<HTMLButtonElement>('[data-load]'))button.onclick=()=>{void load(button.dataset.load!).catch(error=>errors.push(String(error)));};
document.getElementById('showProgress')!.onclick=()=>progress.open();document.getElementById('showHologram')!.onclick=()=>{progress.panel.close();void hologram.open();};
(window as any).businessFixture={...createHologramProgressProbe(()=>({viewer,engineering,progress,hologram,frames})),viewer,engineering,progress,hologram,coordinator,load,remove,focus,frames,stats,getInstances:()=>[...instances.values()],setContext:(next:EngineeringContext|null)=>{context=next;engineering.synchronize();progress.synchronize();hologram.synchronize();}};
try{await load('A001');(window as any).businessFixture.ready=true;}catch(error){errors.push(String(error));(window as any).businessFixture.failure=String(error);}