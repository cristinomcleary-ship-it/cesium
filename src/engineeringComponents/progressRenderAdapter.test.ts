import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root=resolve(import.meta.dirname,'../..'),out=join(root,'output/engineering-progress-tests');mkdirSync(out,{recursive:true});
const boundary=`
export const VERSION='1.144.0',SceneMode={SCENE3D:3},Pass={TRANSLUCENT:8},BlendingState={ALPHA_BLEND:{enabled:true}};
export const programs=[],states=[];export let failCompile=false;let failCompileAt=Infinity;
export function reset(){programs.length=states.length=0;failCompile=false;failCompileAt=Infinity;}export function injectFailure(){failCompile=true;}export function injectFailureAfter(successfulCreates){failCompileAt=programs.length+successfulCreates+1;}
export const DrawCommand={shallowClone:c=>({...c,derivedCommands:{}})};
export const ShaderProgram={fromCache:options=>{const p={id:programs.length+100,...options,destroyed:false,get allUniforms(){if(failCompile||programs.length===failCompileAt)throw Error('GPU compile rejected');return{};},destroy(){this.destroyed=true;},isDestroyed(){return this.destroyed;}};programs.push(p);return p;}};
export const DerivedCommand={createPickDerivedCommand:(_scene,c)=>({pickCommand:{...c,derivedCommands:{}},shaderProgramId:c.shaderProgram.id}),createLogDepthCommand:c=>({command:{...c,derivedCommands:{}},shaderProgramId:c.shaderProgram.id})};
export const shadowResults=[];
export const ShadowMap={createCastDerivedCommand:(maps,source,dirty,context,result={})=>{result.castCommands=maps.map(()=>({...source,derivedCommands:{},execute(ctx){ctx.executedPass=ctx.uniformState.pass;}}));result.castShaderProgramId=source.shaderProgram.id;shadowResults.push({result,dirty});return result;}};
export const RenderState={getState:s=>structuredClone(s),fromCache:options=>{const state={options};states.push(state);return state;},removeFromCache:options=>{const s=states.find(s=>s.options===options);if(s)s.removed=true;}};
`;
const result=await build({stdin:{contents:"export * from './src/engineeringComponents/progressRenderAdapter.ts';export * from 'gpu-boundary';",resolveDir:root},bundle:true,write:false,platform:'node',format:'esm',target:'node24',plugins:[{name:'gpu-boundary',setup(b){b.onResolve({filter:/^(cesium|gpu-boundary)$/},()=>({path:'gpu',namespace:'gpu'}));b.onLoad({filter:/.*/,namespace:'gpu'},()=>({contents:boundary,loader:'js'}));}}]});
const compiled=join(mkdtempSync(join(out,'adapter-')),'test.mjs');writeFileSync(compiled,result.outputFiles[0].text);const code=await import(pathToFileURL(compiled).href);
function shaderSource(){return{defines:['LIGHTING_UNLIT','ALPHA_MODE_MASK'],sources:['struct ProcessedAttributes { vec3 positionEC; };\nvoid lightingStage(inout czm_modelMaterial m, ProcessedAttributes a) {}\nvoid main() { lightingStage(material, attributes); if (material.alpha < 0.5) discard; out_FragColor=vec4(material.diffuse,material.alpha); }'],clone(){return{...this,defines:[...this.defines],sources:[...this.sources]};}};}
function event(){const listeners=new Set<()=>void>();return{listeners,addEventListener(fn:()=>void){listeners.add(fn);return()=>listeners.delete(fn);},raise(){for(const f of [...listeners])f();}};}
function environment(){
 code.reset();const source=shaderSource();const shader={id:1,vertexShaderSource:{},fragmentShaderSource:source,_attributeLocations:{position:0}};
 const commands=[0,1].map(i=>({owner:null,pickId: "czm_pickColor",derivedCommands:{},shaderProgram:shader,uniformMap:{texture:()=>i},renderState:{cull:{enabled:true},depthMask:true},pass:7,modelMatrix:{value:i},vertexArray:{id:i},boundingVolume:{radius:i+1},castShadows:true}));
 const postRender=event(),preUpdate=event(),viewer={destroyed:false,isDestroyed(){return this.destroyed;},scene:{postRender,preUpdate,context:{},requests:0,requestRender(){this.requests++;}}};
 const nodes=commands.map((command,_id)=>({_id,children:[],runtimePrimitives:[{drawCommand:{command}}]}));
 const model={ready:true,destroyed:false,isDestroyed(){return this.destroyed;},_drawCommandsBuilt:true,_sceneGraph:{_runtimeNodes:nodes},update(frame:any){frame.commandList.push(...nodes.map(n=>n.runtimePrimitives[0].drawCommand.command));this._drawCommandsBuilt=true;}};
 commands.forEach(c=>(c as any).owner=model);const original=model.update,bindings=nodes.map(n=>({componentId:`C${n._id}`,nodeIndices:[n._id]}));
 const make=(options={})=>new code.EngineeringProgressRenderAdapter(viewer,model,bindings,options);
 const frame=(passes={render:true},mode=3)=>{const f={commandList:[] as any[],passes,mode};model.update(f);return f;};
 return{viewer,model,commands,original,bindings,make,frame,nodes,postRender,preUpdate};
}

test('appearance defaults/ranges are finite, atomic, and ignore unrelated callback fields',()=>{
 assert.deepEqual(code.validateProgressAppearance({}),code.DEFAULT_PROGRESS_APPEARANCE);
 for(const value of [NaN,Infinity,-1,0,1])assert.throws(()=>code.validateProgressAppearance({pendingOpacity:value}));
 for(const [key,value]of [['flowSpeed',6],['flowIntensity',1.1],['flowWidth',0.01]])assert.throws(()=>code.validateProgressAppearance({[key]:value}));
 assert.deepEqual(Object.keys(code.validateProgressAppearance({onError(){}})).sort(),['flowIntensity','flowSpeed','flowWidth','pendingOpacity']);
});
test('invalid or duplicate node mapping cannot take model update ownership',()=>{
 const e=environment();assert.throws(()=>new code.EngineeringProgressRenderAdapter(e.viewer,e.model,[...e.bindings,e.bindings[0]]));assert.equal(e.model.update,e.original);assert.equal(e.preUpdate.listeners.size,0);
 assert.throws(()=>new code.EngineeringProgressRenderAdapter(e.viewer,e.model,[{componentId:'bad',nodeIndices:[100]}]));assert.equal(e.model.update,e.original);
});
test('states reject unknown scope IDs or invalid values before any component changes',()=>{
 const e=environment(),a=e.make();a.setEnabled(true);a.setStates([{componentId:'C0',status:'inProgress'}]);
 assert.throws(()=>a.setStates([{componentId:'C0',status:'completed'},{componentId:'outside',status:'pending'}]));
 assert.throws(()=>a.setStates([{componentId:'C0',status:'invalid'}]));const f=e.frame();assert.equal(f.commandList[0].uniformMap.u_engineeringProgressStatus(),1);a.dispose();
});
test('completed, disabled, picking, depth and non-3D retain original commands and materials',()=>{
 const e=environment(),a=e.make();assert.deepEqual(e.frame().commandList,e.commands);a.setEnabled(true);a.setStates(e.bindings.map(b=>({componentId:b.componentId,status:'completed'})));assert.deepEqual(e.frame().commandList,e.commands);assert.equal(code.programs.length,0);
 a.setStates([{componentId:'C0',status:'pending'}]);for(const [passes,mode]of [[{render:true,pick:true},3],[{render:true,pickVoxel:true},3],[{render:true,depth:true},3],[{pick:true},3],[{render:true},2]] as const)assert.deepEqual(e.frame(passes as any,mode).commandList,e.commands);
 assert.equal(code.programs.length,0);a.dispose();
});
test('pending derives only visual transparency; cached source and author alpha discard are immutable',()=>{
 const e=environment(),a=e.make();a.setEnabled(true);const f=e.frame(),d=f.commandList[0];assert.notEqual(d,e.commands[0]);assert.equal(d.pass,8);assert.equal(d.renderState.options.depthMask,false);assert.equal(d.renderState.options.cull.enabled,false);assert.equal(e.commands[0].pass,7);assert.equal(e.commands[0].renderState.depthMask,true);assert.equal(e.commands[0].shaderProgram.fragmentShaderSource.sources[0].includes('engineeringProgress'),false);
 const source=code.programs[0].fragmentShaderSource.sources.join('\n');assert.match(source,/if \(material.alpha < 0.5\) discard;/);assert.match(source,/uniform float u_engineeringProgressStatus;/);assert.match(source,/if \(u_engineeringProgressStatus > 0.0\)/);assert.match(source,/u_engineeringProgressStatus < 0.0.*out_FragColor.a \*= u_engineeringProgressParameters.y/);assert.ok(source.indexOf('struct ProcessedAttributes')<source.indexOf('void engineeringProgressLighting'));assert.ok(source.indexOf('void engineeringProgressOriginalMain')<source.indexOf('out_FragColor.a *= u_engineeringProgressParameters.y'));assert.equal(code.programs.length,1);assert.equal(e.frame().commandList[0],d);a.dispose();assert.ok(code.programs.every((p:any)=>p.destroyed));assert.ok(code.states.every((s:any)=>s.removed));
});
test('flow parameters update uniforms without rebuilding shader and only moving visible flow requests animation',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);const f=e.frame(),requests=e.viewer.scene.requests;e.postRender.raise();assert.equal(e.viewer.scene.requests,requests+1);
 a.setAppearance({flowSpeed:0,flowIntensity:.2,flowWidth:.4});assert.equal(f.commandList[0].uniformMap.u_engineeringProgressParameters().z,.2);assert.equal(f.commandList[0].uniformMap.u_engineeringProgressParameters().w,.4);const next=e.viewer.scene.requests;e.postRender.raise();assert.equal(e.viewer.scene.requests,next);assert.equal(code.programs.length,1);a.dispose();
});
test('nested suspension preserves latest state and does not reenable after disposal',()=>{
 const e=environment(),a=e.make();a.setEnabled(true);const x=a.suspend(),y=a.suspend();a.setStates([{componentId:'C0',status:'inProgress'}]);assert.deepEqual(e.frame().commandList,e.commands);x();x();assert.deepEqual(e.frame().commandList,e.commands);y();assert.equal(e.frame().commandList[0].uniformMap.u_engineeringProgressStatus(),1);const z=a.suspend();a.dispose();z();assert.equal(e.model.update,e.original);assert.equal(e.postRender.listeners.size,0);assert.equal(e.preUpdate.listeners.size,0);
});
test('native command rebuild while disabled invalidates cached programs on reenable',()=>{
 const e=environment(),a=e.make();a.setEnabled(true);e.frame();const first=code.programs[0];a.setEnabled(false);e.model._drawCommandsBuilt=false;e.nodes[0].runtimePrimitives[0].drawCommand.command={...e.commands[0]} as any;e.frame();a.setEnabled(true);const f=e.frame();assert.equal(first.destroyed,true);assert.equal(a.getStats().bindingsRebuilt,2);assert.notEqual(f.commandList[0],e.nodes[0].runtimePrimitives[0].drawCommand.command);a.dispose();
});
test('compile failure rolls back the whole submission and cannot interrupt native rendering via reporter',()=>{
 const e=environment(),a=e.make({onError(){throw Error('reporter failure');}});a.setEnabled(true);code.injectFailure();const f=e.frame();assert.deepEqual(f.commandList,e.commands);assert.equal(a.getStats().enabled,false);assert.match(a.getStats().error,/GPU compile rejected/);assert.ok(code.programs.every((p:any)=>p.destroyed));assert.deepEqual(e.frame().commandList,e.commands);a.dispose();
});
test('dispose preserves another update owner and releases destroyed model event subscriptions',()=>{
 const e=environment(),a=e.make();a.setEnabled(true);const external=()=>{};e.model.update=external;e.preUpdate.raise();assert.equal(a.getStats().enabled,false);const requests=e.viewer.scene.requests;a.setEnabled(true);assert.equal(e.viewer.scene.requests,requests);a.setEnabled(false);a.setEnabled(true);assert.match(a.getStats().error,/所有者已变化/);a.dispose();assert.equal(e.model.update,external);
 const f=environment(),b=f.make();b.setEnabled(true);f.model.destroyed=true;f.preUpdate.raise();assert.equal(b.getStats().disposed,true);assert.equal(f.preUpdate.listeners.size,0);assert.equal(f.postRender.listeners.size,0);
});

test('effect scope preserves real states, native commands outside scope, and clears owned caches on disable',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'pending'}]);a.setEnabled(true);a.setEffectComponentIds(new Set(['C0']));let f=e.frame();assert.notEqual(f.commandList[0],e.commands[0]);assert.equal(f.commandList[1],e.commands[1]);assert.equal(a.getStats().effectComponents,1);assert.throws(()=>a.setEffectComponentIds(new Set(['outside'])));assert.equal(a.getStats().effectComponents,1);a.setEffectComponentIds(undefined);f=e.frame();assert.equal(f.commandList[1].uniformMap.u_engineeringProgressStatus(),-1);assert.equal(f.commandList[1].uniformMap.u_engineeringProgressParameters().y,.35);a.setEnabled(false);assert.equal(a.getStats().programs,0);assert.equal(a.getStats().cachedCommands,0);assert.deepEqual(e.frame().commandList,e.commands);a.setEnabled(true);a.setEffectComponentIds(new Set());assert.deepEqual(e.frame().commandList,e.commands);a.dispose();
});

test('mixed completed with a different native program stays on its exact native command',()=>{
 const e=environment();e.commands[1].shaderProgram={...e.commands[0].shaderProgram};const a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);let f=e.frame();assert.equal(f.commandList[1],e.commands[1]);assert.notEqual(f.commandList[0],e.commands[0]);assert.equal(f.commandList[0].uniformMap.u_engineeringProgressStatus(),1);assert.equal(a.getStats().visualCommands,1);a.setStates([{componentId:'C0',status:'completed'}]);f=e.frame();assert.deepEqual(f.commandList,e.commands);a.dispose();
});

test('normal-frame ID derivatives keep native shader and discard without aliasing source caches',()=>{
 const e=environment(),a=e.make();a.setEnabled(true);const f=e.frame(),visual=f.commandList[0],native=e.commands[0];
 assert.notEqual(visual.shaderProgram,native.shaderProgram);assert.deepEqual(native.derivedCommands,{});
 assert.equal(visual.derivedCommands.picking.pickCommand.shaderProgram,native.shaderProgram);assert.equal(visual.derivedCommands.picking.shaderProgramId,visual.shaderProgram.id);
 assert.equal(visual.derivedCommands.logDepth.command.derivedCommands.picking.pickCommand.shaderProgram,native.shaderProgram);
 assert.notEqual(visual.derivedCommands.picking.pickCommand,native);assert.ok(a.getStats().nativeIdProgramsReused>0);a.dispose();
});

test('reconciling the same enabled request does not wake hidden scenes or retry GPU failures',()=>{
 const e=environment(),a=e.make();const initial=e.viewer.scene.requests;for(let i=0;i<4;i++)a.setEnabled(false);assert.equal(e.viewer.scene.requests,initial);
 a.setEnabled(true);const first=e.viewer.scene.requests;for(let i=0;i<4;i++)a.setEnabled(true);assert.equal(e.viewer.scene.requests,first);
 code.injectFailure();e.frame();assert.equal(a.getStats().enabled,false);const failure=a.getStats().error,failed=e.viewer.scene.requests,programs=code.programs.length;
 for(let i=0;i<4;i++){a.setEnabled(true);e.preUpdate.raise();assert.deepEqual(e.frame().commandList,e.commands);}assert.equal(a.getStats().error,failure);assert.equal(e.viewer.scene.requests,failed);assert.equal(code.programs.length,programs);
 a.setEnabled(false);const off=e.viewer.scene.requests;for(let i=0;i<4;i++)a.setEnabled(false);assert.equal(e.viewer.scene.requests,off);assert.equal(a.getStats().error,undefined);
 code.reset();a.setEnabled(true);e.frame();assert.equal(a.getStats().enabled,true);assert.ok(code.programs.length>0);a.dispose();
});


test('in-place model update rebuild with unchanged graph and final built flag rebinds the same frame',()=>{
 const e=environment();let rebuild=false;const original=e.model.update;
 e.model.update=function(frame:any){if(rebuild){for(const n of e.nodes)n.runtimePrimitives[0].drawCommand={command:{...n.runtimePrimitives[0].drawCommand.command,derivedCommands:{}}};rebuild=false;}original.call(this,frame);};
 const a=e.make();a.setStates(e.bindings.map(b=>({componentId:b.componentId,status:'inProgress'})));a.setEnabled(true);e.frame();const graph=e.model._sceneGraph,before=a.getStats().bindingsRebuilt;
 rebuild=true;const frame=e.frame();assert.equal(e.model._sceneGraph,graph);assert.equal(e.model._drawCommandsBuilt,true);assert.equal(a.getStats().bindingsRebuilt,before+1);assert.equal(a.getStats().visualCommands,2);assert.notEqual(frame.commandList[0],e.nodes[0].runtimePrimitives[0].drawCommand.command);assert.equal(a.getStats().error,undefined);a.dispose();
});


test('native shadow casts survive repeated dirty rebuilds without aliasing source or native cache',()=>{
 const e=environment();(e.viewer.scene as any)._frameState={shadowState:{shadowsEnabled:true,shadowMaps:[{}],lastDirtyTime:1}};
 const a=e.make();a.setEnabled(true);const target=e.frame().commandList[0];const source=e.commands[0],originalDerived=source.derivedCommands;
 for(const epoch of [1,2,2]){
  (e.viewer.scene as any)._frameState.shadowState.lastDirtyTime=epoch;
  const fromVisual={castCommands:[{...target,shaderProgram:target.shaderProgram}],castShaderProgramId:target.shaderProgram.id};target.derivedCommands.shadows=fromVisual;
  const own=target.derivedCommands.shadows.castCommands[0],native=code.shadowResults.at(-1).result.castCommands[0];
  assert.equal(own.shaderProgram,source.shaderProgram);assert.equal(own.renderState,source.renderState);assert.equal(own.uniformMap,source.uniformMap);assert.equal(own.pass,source.pass);assert.notEqual(own,native);assert.notEqual(target.derivedCommands.shadows.castCommands,code.shadowResults.at(-1).result.castCommands);
  const context={executedPass:undefined,uniformState:{pass:8,updatePass(value:number){this.pass=value;}}};own.execute(context,{});assert.equal(context.executedPass,source.pass);assert.equal(context.uniformState.pass,8);
  assert.equal(source.derivedCommands,originalDerived);assert.equal(Object.hasOwn(originalDerived,'shadows'),false);
 }
 assert.deepEqual(code.shadowResults.slice(-3).map((x:any)=>x.dirty),[true,true,false]);a.dispose();
});


test('disabled adapter reserves ownership without any update wrapper or frame callbacks',()=>{
 const e=environment(),a=e.make();
 const untouched=()=>{assert.equal(e.model.update,e.original);assert.equal(e.preUpdate.listeners.size,0);assert.equal(e.postRender.listeners.size,0);};
 untouched();assert.throws(()=>e.make());
 a.setStates([{componentId:'C0',status:'inProgress'}]);a.setAppearance({flowIntensity:.2});a.setEffectComponentIds(new Set(['C0']));untouched();
 for(let i=0;i<3;i++){
  a.setEnabled(true);assert.notEqual(e.model.update,e.original);assert.equal(e.preUpdate.listeners.size,1);assert.equal(e.postRender.listeners.size,1);
  const frame=e.frame();assert.equal(frame.commandList[0].uniformMap.u_engineeringProgressParameters().z,.2);assert.equal(frame.commandList[1],e.commands[1]);
  a.setEnabled(false);untouched();assert.equal(a.getStats().programs,0);assert.equal(a.getStats().cachedCommands,0);
 }
 const external=()=>{};e.model.update=external;a.setEnabled(true);assert.match(a.getStats().error,/所有者已变化/);assert.equal(e.model.update,external);assert.equal(e.preUpdate.listeners.size,0);a.dispose();assert.equal(e.model.update,external);
});

test('GPU failure restores exact native update and zero listeners until explicit off/on',()=>{
 const e=environment(),a=e.make();a.setEnabled(true);code.injectFailure();e.frame();
 assert.equal(e.model.update,e.original);assert.equal(e.preUpdate.listeners.size,0);assert.equal(e.postRender.listeners.size,0);
 const failure=a.getStats().error;a.setEnabled(true);assert.equal(a.getStats().error,failure);assert.equal(e.model.update,e.original);
 a.setEnabled(false);code.reset();a.setEnabled(true);assert.equal(e.preUpdate.listeners.size,1);assert.equal(e.postRender.listeners.size,1);e.frame();assert.equal(a.getStats().enabled,true);a.dispose();assert.equal(e.model.update,e.original);
});


test('deferred removed event callbacks remain inert after detach and fresh attachment',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'}]);a.setEnabled(true);e.frame();
 const oldWatch=[...e.preUpdate.listeners][0],oldFrame=[...e.postRender.listeners][0];
 a.setEnabled(false);let requests=e.viewer.scene.requests;oldWatch();oldFrame();assert.equal(e.viewer.scene.requests,requests);assert.equal(a.getStats().error,undefined);
 a.setEnabled(true);e.frame();requests=e.viewer.scene.requests;oldWatch();oldFrame();assert.equal(e.viewer.scene.requests,requests);assert.equal(a.getStats().enabled,true);a.dispose();
});

test('disabled update preserves inherited property shape and rejects foreign ownership only once',()=>{
 const e=environment();delete (e.model as any).update;Object.setPrototypeOf(e.model,{update:e.original});const messages:string[]=[];
 const a=e.make({onError:(message:string)=>messages.push(message)});assert.equal(Object.hasOwn(e.model,'update'),false);
 a.setEnabled(true);assert.equal(Object.hasOwn(e.model,'update'),true);e.frame();a.setEnabled(false);assert.equal(Object.hasOwn(e.model,'update'),false);assert.equal(e.model.update,e.original);
 const external=()=>{};e.model.update=external;a.setEnabled(true);assert.equal(a.getStats().enabled,false);assert.equal(messages.length,1);
 for(let i=0;i<4;i++)a.setEnabled(true);assert.equal(messages.length,1);assert.equal(e.preUpdate.listeners.size,0);assert.equal(e.postRender.listeners.size,0);a.dispose();assert.equal(e.model.update,external);
});

// Shared-program v2 additions: eight tests, source ownership and lifecycle explicit.
test('same-frame same-program flow and completed share only owned visual program',()=>{
 const e=environment(),sourceBefore=e.commands.map(c=>Object.getOwnPropertyDescriptors(c)),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);const f=e.frame();
 assert.notEqual(f.commandList[0],e.commands[0]);assert.notEqual(f.commandList[1],e.commands[1]);assert.equal(f.commandList[0].shaderProgram,f.commandList[1].shaderProgram);
 assert.equal(f.commandList[0].uniformMap.u_engineeringProgressStatus(),1);assert.equal(f.commandList[1].uniformMap.u_engineeringProgressStatus(),0);
 assert.equal(f.commandList[1].renderState,e.commands[1].renderState);assert.equal(f.commandList[1].pass,e.commands[1].pass);
 assert.equal(f.commandList[1].vertexArray,e.commands[1].vertexArray);assert.equal(f.commandList[1].uniformMap.texture,e.commands[1].uniformMap.texture);
 assert.notEqual(f.commandList[1].uniformMap,e.commands[1].uniformMap);assert.equal(f.commandList[1].uniformMap.texture(),1);assert.equal(f.commandList[0].uniformMap.texture(),0);
 assert.equal(f.commandList[1].uniformMap.u_engineeringProgressParameters(),f.commandList[0].uniformMap.u_engineeringProgressParameters());assert.notEqual(f.commandList[1].uniformMap.u_engineeringProgressStatus,f.commandList[0].uniformMap.u_engineeringProgressStatus);
 a.setAppearance({flowIntensity:.7,flowWidth:.4,flowSpeed:2});assert.ok(Number.isFinite(f.commandList[1].uniformMap.u_engineeringProgressParameters().x));assert.deepEqual({...f.commandList[1].uniformMap.u_engineeringProgressParameters(),x:0},{x:0,y:.35,z:.7,w:.4});assert.equal(f.commandList[1].uniformMap.u_engineeringProgressStatus(),0);assert.equal(f.commandList[0].uniformMap.u_engineeringProgressParameters().z,.7);a.setAppearance({pendingOpacity:.27});assert.equal(f.commandList[0].uniformMap.u_engineeringProgressParameters().y,.27);assert.equal(f.commandList[1].uniformMap.u_engineeringProgressParameters().y,.27);assert.equal(f.commandList[1].uniformMap.u_engineeringProgressStatus(),0);assert.equal(f.commandList[0].uniformMap.u_engineeringProgressStatus(),1);
 e.commands.forEach((c,i)=>{assert.deepEqual(Object.getOwnPropertyDescriptors(c),sourceBefore[i]);assert.equal(Object.hasOwn(c.uniformMap,'u_engineeringProgressParameters'),false);assert.equal(Object.hasOwn(c.uniformMap,'u_engineeringProgressStatus'),false);});
 assert.equal(a.getStats().sharedCompletedCommands,1);assert.equal(a.getStats().completedSharedProgram,true);assert.equal(a.getStats().submittedFlowShaders,1);
 assert.deepEqual(e.commands.map(c=>c.derivedCommands),[{},{}]);assert.equal(f.commandList[1].derivedCommands.picking.pickCommand.shaderProgram,e.commands[1].shaderProgram);
 assert.equal(f.commandList[1].derivedCommands.logDepth.command.derivedCommands.picking.pickCommand.shaderProgram,e.commands[1].shaderProgram);
 assert.match(f.commandList[1].shaderProgram.fragmentShaderSource.sources.join('\n'),/if \(material.alpha < 0.5\) discard;/);a.dispose();
});
test('pure completed never compiles a visual shader, and mixed then all completed returns native commands',()=>{
 const e=environment(),a=e.make();a.setStates(e.bindings.map(b=>({componentId:b.componentId,status:'completed'})));a.setEnabled(true);assert.deepEqual(e.frame().commandList,e.commands);assert.equal(code.programs.length,0);assert.equal(a.getStats().completedSharedProgram,false);
 a.setStates([{componentId:'C0',status:'inProgress'}]);e.frame();assert.equal(a.getStats().sharedCompletedCommands,1);
 a.setStates([{componentId:'C0',status:'completed'}]);assert.deepEqual(e.frame().commandList,e.commands);assert.equal(a.getStats().sharedCompletedCommands,0);assert.equal(a.getStats().submittedFlowShaders,0);a.dispose();
});
test('hidden flow not submitted cannot cause completed sharing, including after a shared frame',()=>{
 const e=environment();let showFlow=false;e.model.update=function(frame:any){frame.commandList.push(...e.commands.filter((_c,i)=>i!==0||showFlow));this._drawCommandsBuilt=true;};
 const a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);assert.deepEqual(e.frame().commandList,[e.commands[1]]);assert.equal(code.programs.length,0);assert.equal(a.getStats().sharedCompletedCommands,0);
 showFlow=true;e.frame();assert.equal(a.getStats().sharedCompletedCommands,1);showFlow=false;assert.deepEqual(e.frame().commandList,[e.commands[1]]);assert.equal(a.getStats().completedSharedProgram,false);a.dispose();
});
test('scope-excluded flow and pending-only scope leave completed native',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);a.setEffectComponentIds(new Set(['C1']));assert.deepEqual(e.frame().commandList,e.commands);assert.equal(code.programs.length,0);
 a.setEffectComponentIds(undefined);e.frame();assert.equal(a.getStats().sharedCompletedCommands,1);a.setStates([{componentId:'C0',status:'pending'}]);const f=e.frame();assert.notEqual(f.commandList[0],e.commands[0]);assert.equal(f.commandList[1],e.commands[1]);assert.equal(a.getStats().sharedCompletedCommands,0);a.dispose();
});
test('different native program objects never share completed even if IDs or text happen to match',()=>{
 const e=environment();e.commands[1].shaderProgram={...e.commands[0].shaderProgram};const a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);const f=e.frame();assert.notEqual(f.commandList[0],e.commands[0]);assert.equal(f.commandList[1],e.commands[1]);assert.equal(a.getStats().sharedCompletedCommands,0);a.dispose();
});
test('pick/depth/non-3D never enter shared visual replacement',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);
 for(const [passes,mode]of [[{render:true,pick:true},3],[{render:true,pickVoxel:true},3],[{render:true,depth:true},3],[{pick:true},3],[{render:true},2]] as const){assert.deepEqual(e.frame(passes as any,mode).commandList,e.commands);assert.equal(a.getStats().completedSharedProgram,false);}assert.equal(code.programs.length,0);a.dispose();
});
test('failure retains complete native submission and stays failed across repeated enable',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);code.injectFailure();assert.deepEqual(e.frame().commandList,e.commands);assert.equal(a.getStats().sharedCompletedCommands,0);assert.equal(a.getStats().enabled,false);assert.equal(a.getStats().cachedCommands,0);assert.equal(e.model.update,e.original);const requests=e.viewer.scene.requests;a.setEnabled(true);assert.equal(e.viewer.scene.requests,requests);assert.deepEqual(e.frame().commandList,e.commands);a.dispose();
});
test('off releases all owned shared resources and restores lazy original update with no callbacks',()=>{
 const e=environment(),a=e.make();assert.equal(e.model.update,e.original);assert.equal(e.postRender.listeners.size,0);assert.throws(()=>e.make());a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);e.frame();const derivedPrograms=[...code.programs];a.setEnabled(false);assert.equal(e.model.update,e.original);assert.equal(e.postRender.listeners.size,0);assert.equal(e.preUpdate.listeners.size,0);assert.equal(a.getStats().cachedCommands,0);assert.equal(a.getStats().programs,0);assert.equal(a.getStats().sharedCompletedCommands,0);assert.ok(derivedPrograms.every((p:any)=>p.destroyed));assert.deepEqual(e.commands.map(c=>c.derivedCommands),[{},{}]);assert.deepEqual(e.frame().commandList,e.commands);assert.throws(()=>e.make());a.dispose();const successor=e.make();assert.equal(successor.getStats().enabled,false);assert.equal(e.model.update,e.original);successor.dispose();
});


test('record component references survive state and effect-scope updates without stale membership or partial validation',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);e.frame();
 const records=e.commands.map(c=>(a as any).nativeCommands.get(c)),components=records.map(r=>r.component),built=a.getStats().bindingsRebuilt;
 assert.equal(components[0],(a as any).states.get('C0'));assert.equal(components[1],(a as any).states.get('C1'));
 a.setEffectComponentIds(new Set(['C1']));assert.deepEqual(e.frame().commandList,e.commands);assert.equal(components[0].inEffect,false);assert.equal(components[1].inEffect,true);
 a.setStates([{componentId:'C0',status:'pending'},{componentId:'C1',status:'inProgress'}]);let f=e.frame();assert.equal(f.commandList[0],e.commands[0]);assert.equal(f.commandList[1].uniformMap.u_engineeringProgressStatus(),1);
 a.setEffectComponentIds(undefined);f=e.frame();assert.equal(f.commandList[0].uniformMap.u_engineeringProgressStatus(),-1);assert.equal(f.commandList[0].uniformMap.u_engineeringProgressParameters().y,.35);assert.equal(f.commandList[1].uniformMap.u_engineeringProgressStatus(),1);
 records.forEach((r,i)=>{assert.equal((a as any).nativeCommands.get(e.commands[i]),r);assert.equal(r.component,components[i]);assert.equal(r.component.inEffect,true);});assert.equal(a.getStats().bindingsRebuilt,built);
 assert.throws(()=>a.setStates([{componentId:'C0',status:'completed'},{componentId:'outside',status:'pending'}]));assert.equal(components[0].status,'pending');
 assert.throws(()=>a.setEffectComponentIds(new Set(['C1','outside'])));assert.equal(components[0].inEffect,true);assert.equal(components[1].inEffect,true);
 a.setEffectComponentIds(new Set());assert.deepEqual(e.frame().commandList,e.commands);assert.equal(a.getStats().visualCommands,0);
 a.setStates([{componentId:'C0',status:'completed'}]);a.setEffectComponentIds(undefined);f=e.frame();assert.equal(f.commandList[0].uniformMap.u_engineeringProgressStatus(),0);assert.equal(a.getStats().sharedCompletedCommands,1);a.dispose();
});

test('record cached command invalidates on shader object, uniform map and render-state identity changes without a graph rebuild',()=>{
 const e=environment(),a=e.make();a.setStates(e.bindings.map(b=>({componentId:b.componentId,status:'inProgress'})));a.setEnabled(true);let f=e.frame();
 const record=(a as any).nativeCommands.get(e.commands[0]),first=record.cached,firstVisual=f.commandList[0],built=a.getStats().bindingsRebuilt,source=e.commands[0];
 source.shaderProgram={...source.shaderProgram};f=e.frame();assert.equal((a as any).nativeCommands.get(source),record);assert.notEqual(record.cached,first);assert.equal(record.cached.sourceShader,source.shaderProgram);assert.notEqual(f.commandList[0].shaderProgram,firstVisual.shaderProgram);assert.equal(f.commandList[0].derivedCommands.picking.pickCommand.shaderProgram,source.shaderProgram);assert.equal(a.getStats().bindingsRebuilt,built);
 const afterShader=record.cached,program=f.commandList[0].shaderProgram;source.uniformMap={texture:()=>77};f=e.frame();assert.notEqual(record.cached,afterShader);assert.equal(record.cached.sourceUniforms,source.uniformMap);assert.equal(f.commandList[0].uniformMap.texture,source.uniformMap.texture);assert.equal(f.commandList[0].uniformMap.texture(),77);assert.equal(f.commandList[0].shaderProgram,program);
 const afterUniform=record.cached;source.renderState={cull:{enabled:false},depthMask:true};f=e.frame();assert.notEqual(record.cached,afterUniform);assert.equal(record.cached.sourceState,source.renderState);assert.equal(f.commandList[0].renderState,source.renderState);assert.equal(f.commandList[0].shaderProgram,program);assert.equal(a.getStats().bindingsRebuilt,built);assert.equal(code.programs.length,2);
 a.setStates(e.bindings.map(b=>({componentId:b.componentId,status:'completed'})));assert.deepEqual(e.frame().commandList,e.commands);a.dispose();assert.ok(code.programs.every((p:any)=>p.destroyed));
});

test('second program compile failure publishes no first prepared command and clears all owned record resources atomically',()=>{
 const e=environment();e.commands[1].shaderProgram={...e.commands[0].shaderProgram};const originals=e.commands.map(c=>Object.getOwnPropertyDescriptors(c)),a=e.make();
 a.setStates([{componentId:'C0',status:'pending'},{componentId:'C1',status:'inProgress'}]);a.setEnabled(true);code.injectFailureAfter(1);const f=e.frame();
 assert.equal(code.programs.length,2,'the first program compiled before the injected second failure');assert.equal(code.states.length,1,'the first pending command was fully prepared');
 e.commands.forEach((c,i)=>{assert.equal(f.commandList[i],c,'no partial frame replacement');assert.deepEqual(Object.getOwnPropertyDescriptors(c),originals[i]);});
 assert.ok(code.programs.every((p:any)=>p.destroyed));assert.ok(code.states.every((s:any)=>s.removed));assert.equal(a.getStats().enabled,false);assert.match(a.getStats().error,/GPU compile rejected/);assert.equal(a.getStats().cachedCommands,0);assert.equal(a.getStats().programs,0);
 for(const key of ['submittedRecords','submittedIndices','replacementIndices','replacementCommands'])assert.equal((a as any)[key].length,0,key);
 assert.equal((a as any).nativeCommands.size,0);assert.equal(e.model.update,e.original);assert.equal(e.preUpdate.listeners.size,0);assert.equal(e.postRender.listeners.size,0);
 const requests=e.viewer.scene.requests;a.setEnabled(true);assert.equal(e.viewer.scene.requests,requests);assert.deepEqual(e.frame().commandList,e.commands);a.dispose();
});

test('off drops high-water scratch references and native records while retaining business states for fresh reattachment',()=>{
 const e=environment(),a=e.make();a.setStates([{componentId:'C0',status:'inProgress'},{componentId:'C1',status:'completed'}]);a.setEnabled(true);e.frame();
 const oldRecords=e.commands.map(c=>(a as any).nativeCommands.get(c)),components=oldRecords.map(r=>r.component),programs=[...code.programs];
 assert.ok((a as any).submittedRecords.length>=2);assert.ok((a as any).replacementCommands.length>=2);
 a.setEffectComponentIds(new Set());assert.deepEqual(e.frame().commandList,e.commands);assert.equal(a.getStats().visualCommands,0);assert.ok((a as any).submittedRecords.length>=2,'capacity retained only while attached');
 a.setEnabled(false);for(const key of ['submittedRecords','submittedIndices','replacementIndices','replacementCommands'])assert.equal((a as any)[key].length,0,key);
 assert.equal((a as any).nativeCommands.size,0);assert.equal((a as any).derived.size,0);assert.equal((a as any).submittedFlowPrograms.size,0);assert.ok(programs.every((p:any)=>p.destroyed));assert.equal(e.model.update,e.original);assert.equal(e.preUpdate.listeners.size,0);assert.equal(e.postRender.listeners.size,0);
 assert.equal((a as any).states.size,2);components.forEach((c,i)=>assert.equal((a as any).states.get('C'+i),c));
 a.setStates([{componentId:'C0',status:'completed'},{componentId:'C1',status:'inProgress'}]);a.setEffectComponentIds(undefined);assert.equal(e.model.update,e.original);a.setEnabled(true);const f=e.frame();
 e.commands.forEach((c,i)=>{const record=(a as any).nativeCommands.get(c);assert.notEqual(record,oldRecords[i]);assert.equal(record.component,components[i]);});assert.equal(f.commandList[0].uniformMap.u_engineeringProgressStatus(),0);assert.equal(f.commandList[1].uniformMap.u_engineeringProgressStatus(),1);
 a.dispose();assert.equal((a as any).states.size,0);assert.equal((a as any).nativeCommands.size,0);for(const key of ['submittedRecords','submittedIndices','replacementIndices','replacementCommands'])assert.equal((a as any)[key].length,0);assert.equal(e.model.update,e.original);
});
