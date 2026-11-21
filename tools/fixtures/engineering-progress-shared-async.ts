import { BoundingSphere, Cartesian3, Color, Matrix4, Model, PostProcessStage, type Viewer } from 'cesium';
import { EngineeringProgressRenderAdapter } from '../../src/engineeringComponents/progressRenderAdapter';
import { EngineeringRenderAdapter, type EngineeringNodeBinding } from '../../src/engineeringComponents/renderAdapter';
import { EngineeringOcclusionRenderer } from '../../src/engineeringComponents/occlusion';
import { readGlbJson } from '../../src/engineeringComponents/catalog';

/** Ignored fixture: actual A001 cap/column geometry, original PNG, delayed transport only. */
export function createSharedAsyncTextureCheck(input: {
  viewer: Viewer; original: Model; originalProgress: EngineeringProgressRenderAdapter;
  bindings: readonly EngineeringNodeBinding[]; bytes: ArrayBuffer; chosen: string;
  renderer: EngineeringOcclusionRenderer; frames: () => Promise<void>; errors: readonly string[];
  windowPosition?: unknown;
}) {
  const { viewer, original, originalProgress, bindings, bytes, chosen, renderer, frames, errors } = input;
  const scene = viewer.scene, context = (scene as any).context;
  const previous = { show: original.show, progress: originalProgress.getStats().enabled,
    destination: Cartesian3.clone(viewer.camera.positionWC), direction: Cartesian3.clone(viewer.camera.directionWC), up: Cartesian3.clone(viewer.camera.upWC), near: viewer.camera.frustum.near };
  let copy: Model | undefined, display: EngineeringRenderAdapter | undefined, effect: EngineeringProgressRenderAdapter | undefined;
  let remove: (() => void) | undefined, removeReady: (() => void) | undefined, url: string | undefined, stage: PostProcessStage | undefined;
  let readyEventCount = 0, texturesReady = false, flowId = '', beforeNativeHash = '', beforeBindings = 0, disposed = false;
  let roi: Uint8Array | undefined, flowRoi: Uint8Array | undefined, width = 0, height = 0;
  const ensure = (condition: unknown, message: string) => { if (!condition) throw Error('Shared async texture: ' + message); };
  const hash = async (data: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(v => v.toString(16).padStart(2, '0')).join('');
  const commands = (id: string): any[] => {
    const nodes = (copy as any)._sceneGraph._runtimeNodes, out: any[] = [];
    const visit = (index: number) => { const node = nodes[index]; for (const p of node.runtimePrimitives) out.push(p.drawCommand.command); node.children.forEach(visit); };
    bindings.find(b => b.componentId === id)!.nodeIndices.forEach(visit); return out;
  };
  const idPixels = () => context.readPixels({ framebuffer: (scene as any)._view.sceneFramebuffer.getIdFramebuffer(), x: 0, y: 0, width, height }) as Uint8Array;
  const colors = (id: string) => (copy as any)._pickIds.filter((p: any) => display!.componentIdFromPick(p.object) === id).map((p: any) =>
    [p.color.red, p.color.green, p.color.blue, p.color.alpha].map(Color.floatToByte));
  const match = (data: Uint8Array, index: number, values: number[][]) => values.some(value => value.every((v, channel) => data[index * 4 + channel] === v));
  const mask = (ids: Uint8Array, values: number[][]) => {
    const out = new Uint8Array(width * height);
    for (let y = 4; y < height - 4; y++) for (let x = 4; x < width - 4; x++) {
      const index = y * width + x; let interior = true;
      for (const dy of [-4, 0, 4]) for (const dx of [-4, 0, 4]) interior &&= match(ids, index + dy * width + dx, values);
      if (interior) out[index] = 1;
    }
    return out;
  };
  const read = async (status: 'native' | 'completed') => {
    const ids = idPixels(), pixels = context.readPixels({ x: 0, y: 0, width, height }) as Uint8Array;
    const currentRoi = mask(ids, colors(chosen)), currentFlowRoi = mask(ids, colors(flowId));
    roi ??= currentRoi; flowRoi ??= currentFlowRoi;
    ensure(currentRoi.every((v, i) => v === roi![i]) && currentFlowRoi.every((v, i) => v === flowRoi![i]), 'fixed actual ID masks changed');
    const select = (selection: Uint8Array) => { const out: number[] = []; for (let i = 0; i < selection.length; i++) if (selection[i]) out.push(...pixels.subarray(i * 4, i * 4 + 4)); return new Uint8Array(out); };
    const completedPixels = select(roi), flowingPixels = select(flowRoi);
    ensure(completedPixels.length > 80 && flowingPixels.length > 80, 'both real cap and column must have nonempty inset pixels');
    const originals = commands(chosen), flows = commands(flowId), list = (scene as any)._frameState.commandList as any[];
    const source = originals.find(a => flows.some(b => a.shaderProgram === b.shaderProgram));
    ensure(source, 'cap and column no longer share an actual native shader');
    const flowSource = flows.find(b => b.shaderProgram === source.shaderProgram);
    const find = (s: any) => list.find(c => c.vertexArray === s.vertexArray && c.modelMatrix === s.modelMatrix && c.count === s.count && c.offset === s.offset);
    const visual = find(source), flowVisual = find(flowSource), stats = effect!.getStats();
    ensure(visual && flowVisual && flowVisual.uniformMap.u_engineeringProgressStatus?.() > 0, 'both commands must be submitted and column must remain flow');
    const y = visual.uniformMap.u_engineeringProgressStatus?.();
    const nativeFields = ['pass', 'renderState', 'vertexArray', 'count', 'offset', 'instanceCount', 'modelMatrix'].every(key => visual[key] === source[key]);
    if (status === 'completed') ensure(stats.sharedCompletedCommands > 0 && y === 0 && visual !== source && visual.shaderProgram === flowVisual.shaderProgram && nativeFields, 'completed must actually execute the shared y=0 derivative with native state');
    else ensure(visual === source, 'native baseline must exclude only cap from the effect scope');
    ensure(!stats.error, stats.error ?? 'progress error');
    const index = roi.findIndex(v => v === 1), x = index % width, yPixel = Math.floor(index / width);
    const depth = renderer.readDepthPixel(x, yPixel), independent = renderer.readDetectionPixel(x, yPixel);
    ensure(depth < 1, 'independent physical depth must contain the cap');
    return { status, texturesReady, readyEventCount, chosen, flowId, completedHash: await hash(completedPixels), completedPixels: completedPixels.length / 4,
      flowHash: await hash(flowingPixels), flowPixels: flowingPixels.length / 4, idHash: await hash(ids), maskHash: await hash(roi), depth, independent,
      progress: stats, parameter: y, nativeIdentity: visual === source, nativeFields, sharedShader: visual.shaderProgram === flowVisual.shaderProgram,
      depthCacheEligible: display!.isStaticDepthCacheEligible(), errors: [...errors] };
  };
  const state = async (status: 'native' | 'completed') => {
    effect!.setEffectComponentIds(new Set(status === 'native' ? [flowId] : [chosen, flowId])); await frames(); return read(status);
  };
  const compare = (native: Awaited<ReturnType<typeof read>>, shared: Awaited<ReturnType<typeof read>>) => {
    ensure(native.completedHash === shared.completedHash, 'completed inset material pixels differ from native with the same column flow');
    ensure(native.idHash === shared.idHash && native.maskHash === shared.maskHash, 'native ID pixels changed');
    ensure(native.depth === shared.depth && JSON.stringify(native.independent) === JSON.stringify(shared.independent), 'independent physical depth/detection changed');
  };
  return {
    async start() {
      ensure(chosen === 'A001_cap_01', 'this boundary uses the verified textured A001 cap');
      originalProgress.setEnabled(false);
      const document = readGlbJson(bytes) as any;
      ensure(document.images.length === 1 && document.images[0].bufferView !== undefined, 'requires original single embedded PNG');
      document.images[0] = { uri: location.origin + '/__engineering_delayed_texture/A001.png' };
      const json = new TextEncoder().encode(JSON.stringify(document)), length = Math.ceil(json.length / 4) * 4;
      const binary = new Uint8Array(bytes).slice(20 + new DataView(bytes).getUint32(12, true)), data = new Uint8Array(20 + length + binary.length), view = new DataView(data.buffer);
      view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, data.length, true); view.setUint32(12, length, true); view.setUint32(16, 0x4e4f534a, true);
      data.fill(32, 20, 20 + length); data.set(json, 20); data.set(binary, 20 + length);
      url = URL.createObjectURL(new Blob([data], { type: 'model/gltf-binary' }));
      copy = await Model.fromGltfAsync({ url, modelMatrix: Matrix4.clone(original.modelMatrix), incrementallyLoadTextures: true });
      removeReady = copy.texturesReadyEvent.addEventListener(() => { texturesReady = true; readyEventCount++; });
      scene.primitives.add(copy); while (!copy.ready) await frames();
      display = new EngineeringRenderAdapter(viewer, copy, bindings); remove = renderer.add(display); original.show = false;
      const sourcePrograms = new Set(commands(chosen).map(c => c.shaderProgram)), center = display.getComponentBounds(chosen)!;
      const candidates = bindings.filter(b => /column/i.test(b.componentId) && commands(b.componentId).some(c => sourcePrograms.has(c.shaderProgram)))
        .map(b => ({ id: b.componentId, distance: Cartesian3.distance(center.center, display!.getComponentBounds(b.componentId)!.center) })).sort((a, b) => a.distance - b.distance);
      ensure(candidates.length, 'no actual same-shader column before texture readiness'); flowId = candidates[0].id;
      display.applyStates(bindings.map(b => ({ componentId: b.componentId, visible: b.componentId === chosen || b.componentId === flowId, occlusion: b.componentId === chosen || b.componentId === flowId })));
      const union = BoundingSphere.union(center, display.getComponentBounds(flowId)!, new BoundingSphere());
      viewer.camera.setView({ destination: Cartesian3.subtract(union.center, Cartesian3.multiplyByScalar(previous.direction, Math.max(15, union.radius * 3.5), new Cartesian3()), new Cartesian3()), orientation: { direction: previous.direction, up: previous.up } }); viewer.camera.frustum.near = .5;
      stage = scene.postProcessStages.add(new PostProcessStage({ name: 'shared-async-real-id', fragmentShader: 'uniform sampler2D colorTexture; in vec2 v_textureCoordinates; void main(){out_FragColor=texture(colorTexture,v_textureCoordinates);}' })); stage.selected = [];
      effect = new EngineeringProgressRenderAdapter(viewer, copy, bindings); effect.setAppearance({ flowSpeed: 0, flowIntensity: .8 });
      effect.setStates(bindings.map(b => ({ componentId: b.componentId, status: b.componentId === flowId ? 'inProgress' : 'completed' })));
      effect.setEffectComponentIds(new Set([flowId])); effect.setEnabled(true); renderer.setEnabled(true); await frames();
      width = scene.drawingBufferWidth; height = scene.drawingBufferHeight;
      return { ready: copy.ready, texturesReady, chosen, flowId, incremental: copy.incrementallyLoadTextures,
        originalBinaryPreserved: binary.every((v, i) => data[20 + length + i] === v), matrixUnchanged: Matrix4.equals(copy.modelMatrix, original.modelMatrix) };
    },
    async before() {
      ensure(!texturesReady, 'route must still hold the original PNG');
      const native = await state('native'), shared = await state('completed'); compare(native, shared);
      beforeNativeHash = native.completedHash; beforeBindings = effect!.getStats().bindingsRebuilt;
      return { native, shared, rows: [native, shared], beforeNativeHash, beforeBindings, errors: [...errors] };
    },
    async after() {
      const deadline = performance.now() + 15000; while (!texturesReady) { ensure(performance.now() < deadline, 'original PNG never became ready'); await frames(); } await frames();
      const stillEnabled = await read('completed');
      ensure(stillEnabled.progress.bindingsRebuilt > beforeBindings, 'texture command rebuild must rebind while shared completed remains enabled');
      const native = await state('native'), shared = await state('completed'); compare(native, shared); compare(native, stillEnabled);
      ensure(native.completedHash !== beforeNativeHash, 'actual original PNG must change cap material pixels');
      ensure(readyEventCount === 1, 'original texture readiness must occur once');
      return { stillEnabled, native, shared, rows: [native, shared], beforeNativeHash, beforeBindings, readyEventCount, errors: [...errors] };
    },
    async dispose() {
      if (!disposed) {
        disposed = true; removeReady?.(); effect?.dispose(); remove?.(); display?.dispose();
        if (copy && !copy.isDestroyed()) scene.primitives.remove(copy); if (stage) scene.postProcessStages.remove(stage); if (url) URL.revokeObjectURL(url);
        original.show = previous.show; viewer.camera.setView({ destination: previous.destination, orientation: { direction: previous.direction, up: previous.up } }); viewer.camera.frustum.near = previous.near;
        if (previous.progress) originalProgress.setEnabled(true); await frames();
      }
      return { disposed: effect?.getStats().disposed ?? true, errors: [...errors] };
    },
  };
}
