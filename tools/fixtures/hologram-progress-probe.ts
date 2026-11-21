import { Color, Matrix4 } from 'cesium';

/** Isolated browser acceptance only: temporarily selects one drawable owner,
 * restores its show/suspension flags, and never changes source geometry/materials. */
export function createHologramProgressProbe(get: () => any) {
  let identity: any;
  const sourceIdentity = () => {
    const { engineering } = get(), model = engineering.businessBinding.instance.model;
    const nodes = model._sceneGraph._runtimeNodes.filter(Boolean);
    return { model, matrix: Array.from(model.modelMatrix), color: model.color ? [model.color.red, model.color.green, model.color.blue, model.color.alpha] : null, blend: model.colorBlendMode,
      nodes: nodes.map((node: any) => ({ node, matrix: Array.from(node.transform), primitives: node.runtimePrimitives.map((p: any) => ({ primitive: p, command: p.drawCommand.command, shader: p.drawCommand.command.shaderProgram })) })) };
  };
  const unchanged = () => {
    if (!identity) return true;
    const now = sourceIdentity();
    return now.model === identity.model && JSON.stringify(now.matrix) === JSON.stringify(identity.matrix)
      && JSON.stringify(now.color) === JSON.stringify(identity.color) && now.blend === identity.blend
      && identity.nodes.every((n: any) => JSON.stringify(Array.from(n.node.transform)) === JSON.stringify(n.matrix)
        && n.primitives.every((p: any) => p.primitive.drawCommand.command === p.command && p.command.shaderProgram === p.shader));
  };
  const digest = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join('');
  const commandProof = () => {
    const { viewer, hologram } = get(), scene = hologram.scene, copy = scene.copy;
    const arrays = new Set(copy._sceneGraph._runtimeNodes.filter(Boolean).flatMap((n: any) => n.runtimePrimitives.map((p: any) => p.drawCommand.command.vertexArray)));
    const commands = viewer.scene._frameState.commandList.filter((c: any) => arrays.has(c.vertexArray));
    return { count: commands.length, statuses: commands.map((c: any) => c.uniformMap?.u_engineeringProgressStatus?.() ?? null),
      opacity: commands.map((c: any) => c.uniformMap?.u_engineeringProgressParameters?.()?.y ?? null),
      source: hologram.binding?.progress?.source, active: scene.progressStats?.active, stats: scene.progressStats,
      color: [copy.color.red, copy.color.green, copy.color.blue, copy.color.alpha], blend: copy.colorBlendMode, originalUnchanged: unchanged() };
  };
  const capture = async (kind: 'source'|'copy') => {
    const { viewer, engineering, hologram, frames } = get(), scene = hologram.scene, model = engineering.businessBinding.instance.model;
    const wasShow = model.show, wasAnnotations = scene.annotations.show;
    try {
      // Source model visibility is independent of the hologram's progress state.
      scene.setSuspended(kind === 'source'); model.show = kind === 'source';
      scene.annotations.show = false; engineering.adapter?.setSelection([]);
      await frames(5);
      const context = viewer.scene.context, width = viewer.scene.drawingBufferWidth, height = viewer.scene.drawingBufferHeight;
      const bytes = context.readPixels({x:0,y:0,width,height}) as Uint8Array;
      const bg = bytes.slice(0,4); let foreground = 0;
      for(let p=0;p<bytes.length;p+=4)if(bytes[p]!==bg[0]||bytes[p+1]!==bg[1]||bytes[p+2]!==bg[2])foreground++;
      return { bytes, width, height, foreground, hash: await digest(bytes), proof: kind === 'copy' ? commandProof() : undefined };
    } finally { model.show = wasShow; scene.setSuspended(false); scene.annotations.show = wasAnnotations; await frames(2); }
  };
  return {
    startHologramProgressIdentity() { identity=sourceIdentity();return { originalUnchanged: unchanged(), originalMatrix: identity.matrix }; },
    hologramProgressProof() { return commandProof(); },
    async hologramProgressPixels() {
      const source = await capture('source'), copy = await capture('copy'), {width,height} = source;
      const isForeground=(bytes:Uint8Array,p:number)=>bytes[p*4]!==bytes[0]||bytes[p*4+1]!==bytes[1]||bytes[p*4+2]!==bytes[2];
      let interior=0,totalDifference=0,maxDifference=0,different=0;
      for(let y=2;y<height-2;y++)for(let x=2;x<width-2;x++){
        const p=y*width+x;let inside=true;
        for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)inside&&=isForeground(source.bytes,p+dy*width+dx)&&isForeground(copy.bytes,p+dy*width+dx);
        if(!inside)continue;interior++;let diff=false;
        for(let j=0;j<3;j++){const d=Math.abs(source.bytes[p*4+j]-copy.bytes[p*4+j]);totalDifference+=d;maxDifference=Math.max(maxDifference,d);diff ||= d!==0;}
        if(diff)different++;
      }
      return { source:{hash:source.hash,foreground:source.foreground},copy:{hash:copy.hash,foreground:copy.foreground,proof:copy.proof},
        interior,different,maxDifference,meanDifference:interior?totalDifference/(interior*3):null,originalUnchanged:unchanged() };
    },
    async hologramProgressCopyPixels(){const {bytes,...result}=await capture('copy');return result;},
    hologramProgressTransform(){const {hologram}=get(),s=hologram.scene;return {copyMatrix:Matrix4.toArray(s.copy.modelMatrix),nodeMatrices:s.prepared.structure.componentIds.map((id:string)=>({id,matrix:Matrix4.toArray(s.copy.getNode(id).matrix)})),color:Color.clone(s.copy.color),originalUnchanged:unchanged()};},
  };
}
