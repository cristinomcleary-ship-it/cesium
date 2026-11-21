import {BoundingSphere,Cartesian3,Color,Matrix4} from 'cesium';
export async function ensureSharedCamera({viewer,target,display,chosen,flowId,frames}:any){
 const scene=viewer.scene,context=(scene as any).context,width=scene.drawingBufferWidth,height=scene.drawingBufferHeight;
 const sphere=BoundingSphere.union(display.getComponentBounds(chosen),display.getComponentBounds(flowId));
 const candidates=[{direction:Cartesian3.clone(viewer.camera.directionWC),up:Cartesian3.clone(viewer.camera.upWC)},...[new Cartesian3(1,.15,-.3),new Cartesian3(-1,.15,-.3),new Cartesian3(.3,1,-.4),new Cartesian3(.3,-1,-.4),new Cartesian3(1,1,-.4),new Cartesian3(-1,-1,-.4)].map(local=>{const direction=Cartesian3.normalize(Matrix4.multiplyByPointAsVector(target.modelMatrix,local,new Cartesian3()),new Cartesian3()),hint=Cartesian3.normalize(Matrix4.multiplyByPointAsVector(target.modelMatrix,Cartesian3.UNIT_Z,new Cartesian3()),new Cartesian3()),right=Cartesian3.normalize(Cartesian3.cross(direction,hint,new Cartesian3()),new Cartesian3()),up=Cartesian3.normalize(Cartesian3.cross(right,direction,new Cartesian3()),new Cartesian3());return{direction,up};})];
 const ids=()=>context.readPixels({framebuffer:(scene as any)._view.sceneFramebuffer.getIdFramebuffer(),x:0,y:0,width,height}) as Uint8Array;
 const colors=(id:string)=>target._pickIds.filter((p:any)=>display.componentIdFromPick(p.object)===id).map((p:any)=>[p.color.red,p.color.green,p.color.blue,p.color.alpha].map(Color.floatToByte));
 const matches=(buffer:Uint8Array,i:number,values:number[][])=>values.some(c=>c.every((v,j)=>buffer[i*4+j]===v));
 const attempts:any[]=[];
 for(const candidate of candidates){viewer.camera.setView({destination:Cartesian3.subtract(sphere.center,Cartesian3.multiplyByScalar(candidate.direction,Math.max(15,sphere.radius*3.5),new Cartesian3()),new Cartesian3()),orientation:candidate});
  display.setState(chosen,{visible:true,occlusion:true});display.setState(flowId,{visible:false,occlusion:true});await frames();const c=ids(),cc=colors(chosen);
  display.setState(chosen,{visible:false,occlusion:true});display.setState(flowId,{visible:true,occlusion:true});await frames();const f=ids(),fc=colors(flowId);
  display.setState(chosen,{visible:true,occlusion:true});await frames();let completed=0,flow=0;for(let i=0;i<width*height;i++){const a=matches(c,i,cc),b=matches(f,i,fc);if(a&&!b)completed++;if(b&&!a)flow++;}
  attempts.push({...candidate,completedPixels:completed,flowPixels:flow});if(completed>=200&&flow>=200)return{chosen,flowId,attempts,selected:attempts.at(-1)};
 }
 throw Error('No bounded camera has both non-overlapping real components: '+JSON.stringify(attempts));
}