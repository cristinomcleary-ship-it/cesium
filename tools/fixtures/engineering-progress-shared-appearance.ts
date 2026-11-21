import { BoundingSphere, Cartesian3, ClippingPlane, ClippingPlaneCollection, Color, Matrix4, Model, PostProcessStage } from 'cesium';
import { EngineeringProgressRenderAdapter } from '../../src/engineeringComponents/progressRenderAdapter';
import { EngineeringRenderAdapter } from '../../src/engineeringComponents/renderAdapter';
import { readGlbJson } from '../../src/engineeringComponents/catalog';
import { ensureSharedCamera } from './engineering-progress-shared-camera';

type Variant = { name: string; kind?: 'MASK' | 'BLEND'; alpha?: number };
// GPU acceptance only. Geometry/BIN bytes are copied intact; only an in-memory
// material JSON variant is used. No production source or original GLB is edited.
export function createSharedAppearanceCheck(ctx: any) {
  const { viewer, model, adapter, renderer, progress, bindings, bytes, chosen, frames, errors, focus } = ctx;
  const scene = viewer.scene as any, context = scene.context;
  const hash = async (data: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(v => v.toString(16).padStart(2, '0')).join('');
  const baseCommands = (target: any, id: string) => {
    const nodes = target._sceneGraph._runtimeNodes, result: any[] = [];
    const visit = (index: number) => { const node = nodes[index]; result.push(...node.runtimePrimitives.map((p: any) => p.drawCommand.command)); node.children.forEach(visit); };
    bindings.find((b: any) => b.componentId === id).nodeIndices.forEach(visit); return result;
  };
  const binary = (data: ArrayBuffer) => new Uint8Array(data).slice(20 + new DataView(data).getUint32(12, true));
  const pack = (variant: Variant) => {
    if (!variant.kind) return new Uint8Array(bytes).slice();
    const doc = readGlbJson(bytes) as any;
    for (const material of doc.materials) {
      material.alphaMode = variant.kind; material.alphaCutoff = .5;
      material.pbrMetallicRoughness ??= {}; material.pbrMetallicRoughness.baseColorFactor ??= [1, 1, 1, 1];
      material.pbrMetallicRoughness.baseColorFactor[3] = variant.alpha;
    }
    const json = new TextEncoder().encode(JSON.stringify(doc)), length = Math.ceil(json.length / 4) * 4, bin = binary(bytes);
    const packed = new Uint8Array(20 + length + bin.length), header = new DataView(packed.buffer);
    header.setUint32(0, 0x46546c67, true); header.setUint32(4, 2, true); header.setUint32(8, packed.length, true);
    header.setUint32(12, length, true); header.setUint32(16, 0x4e4f534a, true);
    packed.fill(32, 20, 20 + length); packed.set(json, 20); packed.set(bin, 20 + length); return packed;
  };
  return { async sharedAppearanceLifecycle() {
    progress.setEnabled(false); await focus(chosen);
    const sourcePrograms = new Set(baseCommands(model, chosen).map(c => c.shaderProgram)), center = adapter.getComponentBounds(chosen)!;
    const candidates = bindings.filter((b: any) => b.componentId !== chosen && baseCommands(model, b.componentId).some(c => sourcePrograms.has(c.shaderProgram)))
      .map((b: any) => ({ id: b.componentId, distance: Cartesian3.distance(center.center, adapter.getComponentBounds(b.componentId)!.center) }))
      .sort((a: any, b: any) => a.distance - b.distance);
    if (!candidates.length) throw Error('Shared appearance acceptance needs two real components with one original shader');
    const flowId = candidates[0].id, union = BoundingSphere.union(center, adapter.getComponentBounds(flowId)!, new BoundingSphere());
    const direction = Cartesian3.clone(viewer.camera.directionWC), up = Cartesian3.clone(viewer.camera.upWC);
    viewer.camera.setView({ destination: Cartesian3.subtract(union.center, Cartesian3.multiplyByScalar(direction, Math.max(15, union.radius * 3.5), new Cartesian3()), new Cartesian3()), orientation: { direction, up } });
    const originalMatrix = Matrix4.toArray(model.modelMatrix), originalColor = Color.clone(model.color), originalShow = model.show, originalLogDepth = scene.logarithmicDepthBuffer;
    const originalBinHash = await hash(binary(bytes));
    const idStage = scene.postProcessStages.add(new PostProcessStage({ name: 'shared-appearance-real-id', fragmentShader: 'uniform sampler2D colorTexture; in vec2 v_textureCoordinates; void main(){out_FragColor=texture(colorTexture,v_textureCoordinates);}' }));
    idStage.selected = [];
    const variants: any[] = [];
    const cases: Variant[] = [{ name: 'original-clone' }, { name: 'synthetic-MASK-below', kind: 'MASK', alpha: .25 }, { name: 'synthetic-MASK-above', kind: 'MASK', alpha: .75 }, { name: 'synthetic-BLEND', kind: 'BLEND', alpha: .35 }];
    try {
      for (const variant of cases) {
        const packed = pack(variant), url = URL.createObjectURL(new Blob([packed], { type: 'model/gltf-binary' }));
        let target: any, display: any, effect: any, remove: (() => void) | undefined, recordingUpdate: any, originalUpdate: any;
        let nativeRows: any[] = [];
        try {
          target = await Model.fromGltfAsync({ url, modelMatrix: Matrix4.clone(model.modelMatrix), incrementallyLoadTextures: false }); scene.primitives.add(target);
          while (!target.ready) await frames(); await frames();
          display = new EngineeringRenderAdapter(viewer, target, bindings); remove = renderer.add(display);
          display.applyStates(bindings.map((b: any) => ({ ...b, visible: b.componentId === chosen || b.componentId === flowId, occlusion: b.componentId === chosen || b.componentId === flowId })));
          adapter.applyStates(bindings.map((b: any) => ({ ...b, visible: false, occlusion: false }))); model.show = false;
          renderer.setEnabled(true); await frames();
          if (variant.name !== 'synthetic-MASK-below') await ensureSharedCamera({ viewer, target, display, chosen, flowId, frames });
          // Record the actual native submitted commands, not runtime base commands:
          // model.color alpha selects native translucent wrapper commands here.
          originalUpdate = target.update;
          recordingUpdate = function (frame: any) {
            const start = frame.commandList.length; originalUpdate.call(this, frame);
            if (!frame.passes.render || frame.passes.pick || frame.passes.depth || frame.passes.pickVoxel) return;
            const componentByVao = new Map<any, string>();
            for (const id of [chosen, flowId]) for (const command of baseCommands(target, id)) componentByVao.set(command.vertexArray, id);
            nativeRows = frame.commandList.slice(start).map((source: any, i: number) => ({ source, index: start + i, id: componentByVao.get(source.vertexArray),
              original: { shaderProgram: source.shaderProgram, uniformMap: source.uniformMap, pass: source.pass, renderState: source.renderState, vertexArray: source.vertexArray, count: source.count, offset: source.offset, instanceCount: source.instanceCount, modelMatrix: source.modelMatrix } }));
          };
          target.update = recordingUpdate;
          effect = new EngineeringProgressRenderAdapter(viewer, target, bindings);
          effect.setStates(bindings.map((b: any) => ({ componentId: b.componentId, status: b.componentId === flowId ? 'inProgress' : 'completed' })));
          effect.setAppearance({ flowSpeed: 0, flowIntensity: .8 }); effect.setEnabled(true); await frames();
          const width = scene.drawingBufferWidth, height = scene.drawingBufferHeight;
          const colorsFor = (id: string) => target._pickIds.filter((p: any) => display.componentIdFromPick(p.object) === id).map((p: any) => [p.color.red, p.color.green, p.color.blue, p.color.alpha].map(Color.floatToByte));
          const readIds = () => context.readPixels({ framebuffer: scene._view.sceneFramebuffer.getIdFramebuffer(), x: 0, y: 0, width, height }) as Uint8Array;
          const matches = (ids: Uint8Array, pixel: number, colors: number[][]) => colors.some(c => c.every((v, j) => ids[pixel * 4 + j] === v));
          const submission = () => {
            const completed = nativeRows.filter(r => r.id === chosen), flow = nativeRows.filter(r => r.id === flowId);
            const visual = (row: any) => scene._frameState.commandList[row.index];
            const flowPrograms = new Set(flow.map(r => visual(r)?.shaderProgram));
            return {
              source: 'actual model.update commandList slice before owned replacement',
              submittedCommands: nativeRows.length, completedCommands: completed.length, flowCommands: flow.length,
              nativeSourceUnchanged: nativeRows.every(r => Object.entries(r.original).every(([key, value]) => r.source[key] === value)),
              nativeFields: completed.every(r => ['pass', 'renderState', 'vertexArray', 'count', 'offset', 'instanceCount', 'modelMatrix'].every(key => visual(r)?.[key] === r.source[key])),
              sharedCommands: completed.filter(r => visual(r) !== r.source && flowPrograms.has(visual(r)?.shaderProgram)).length,
              ownCompletedCommands: completed.filter(r => visual(r) !== r.source).length,
              completedParameters: completed.map(r => visual(r)?.uniformMap.u_engineeringProgressStatus?.() ?? null),
              sourcePrograms: completed.map(r => r.source.shaderProgram.id), visualPrograms: completed.map(r => visual(r)?.shaderProgram?.id),
              sourcePasses: completed.map(r => r.source.pass), visualPasses: completed.map(r => visual(r)?.pass),
              sourceRenderStates: completed.map(r => r.source.renderState.id), visualRenderStates: completed.map(r => visual(r)?.renderState?.id),
              nativeAlphaDefines: completed.map(r => r.source.shaderProgram.fragmentShaderSource.defines.filter((d: string) => d.includes('ALPHA_MODE'))),
              progress: effect.getStats(),
            };
          };
          const snapshot = async (name: string, roi: Uint8Array, flowRoi: Uint8Array) => {
            const ids = readIds(), colors = context.readPixels({ x: 0, y: 0, width, height }) as Uint8Array;
            const select = (mask: Uint8Array) => { const selected: number[] = []; for (let i = 0; i < mask.length; i++) if (mask[i]) selected.push(...colors.subarray(i * 4, i * 4 + 4)); return new Uint8Array(selected); };
            const complete = select(roi), flow = select(flowRoi), first = roi.findIndex(v => v === 1), x = first % width, y = Math.floor(first / width);
            const detection = renderer.framebuffer ? context.readPixels({ framebuffer: renderer.framebuffer, x: 0, y: 0, width, height }) as Uint8Array : undefined;
            return { name, idHash: await hash(ids), colorHash: await hash(colors), completedHash: await hash(complete), completedPixels: complete.length / 4, flowHash: await hash(flow), flowPixels: flow.length / 4,
              depth: first < 0 ? null : renderer.readDepthPixel(x, y), independent: first < 0 ? null : renderer.readDetectionPixel(x, y), detectionHash: detection ? await hash(detection) : null,
              submission: submission(), renderer: renderer.getStats(), color: [target.color.red, target.color.green, target.color.blue, target.color.alpha], logarithmicDepth: scene.logarithmicDepthBuffer, errors: [...errors] };
          };
          const epochs: { name: string; mutate: () => void }[] = [
            { name: 'model-color-alpha-1', mutate: () => { target.color = Color.WHITE; } },
            { name: 'model-color-alpha-.35', mutate: () => { target.color = new Color(.55, .8, 1, .35); } },
            { name: 'model-color-alpha-.65', mutate: () => { target.color = new Color(1, .6, .4, .65); } },
            { name: 'model-color-alpha-1-restored', mutate: () => { target.color = Color.WHITE; } },
          ];
          if (!variant.kind) {
            const clipping = new ClippingPlaneCollection({ planes: [new ClippingPlane(Cartesian3.UNIT_X, 1e8)], enabled: false, edgeWidth: 0 });
            epochs.push(
              { name: 'log-depth-false', mutate: () => { scene.logarithmicDepthBuffer = false; } },
              { name: 'log-depth-true', mutate: () => { scene.logarithmicDepthBuffer = true; } },
              { name: 'clipping-installed-disabled', mutate: () => { target.clippingPlanes = clipping; } },
              { name: 'clipping-enabled-in-place', mutate: () => { clipping.enabled = true; } },
              { name: 'clipping-disabled-in-place', mutate: () => { clipping.enabled = false; } },
            );
          }
          const rows: any[] = [];
          for (const epoch of epochs) {
            // The mutation happens while both completed+flow are actually active.
            // Capture the FIRST resulting rendered frame, then use native-off
            // baselines at the same appearance for exact framebuffer comparisons.
            const before = effect.getStats(), beforeSources = nativeRows.map(r => r.source), beforeGraph = target._sceneGraph;
            let firstFrame: any; const stop = scene.postRender.addEventListener(() => { firstFrame ??= submission(); });
            try { epoch.mutate(); await frames(); } finally { stop(); }
            if (!firstFrame || !firstFrame.completedCommands || !firstFrame.flowCommands) throw Error('Appearance epoch did not submit both real components: ' + epoch.name);
            const firstMutation = { before, firstFrame, after: effect.getStats(), graphSame: target._sceneGraph === beforeGraph,
              submittedSourcesChanged: beforeSources.length !== nativeRows.length || beforeSources.some((source, i) => source !== nativeRows[i]?.source) };
            effect.setEnabled(false); await frames();
            display.setState(flowId, { visible: false, occlusion: true }); await frames(); const completeOnly = readIds();
            display.setState(chosen, { visible: false, occlusion: true }); display.setState(flowId, { visible: true, occlusion: true }); await frames(); const flowOnly = readIds();
            display.setState(chosen, { visible: true, occlusion: true }); await frames();
            // Pipeline rebuilds may allocate fresh native pick IDs. Resolve the
            // current IDs after this epoch, never retain the initial color map.
            const completeIds = colorsFor(chosen), flowIds = colorsFor(flowId);
            const roi = new Uint8Array(width * height), flowRoi = new Uint8Array(width * height);
            for (let y = 4; y < height - 4; y++) for (let x = 4; x < width - 4; x++) {
              const index = y * width + x; let complete = true, flow = true;
              for (const dy of [-4, 0, 4]) for (const dx of [-4, 0, 4]) { const i = index + dy * width + dx; complete &&= matches(completeOnly, i, completeIds) && !matches(flowOnly, i, flowIds); flow &&= matches(flowOnly, i, flowIds) && !matches(completeOnly, i, completeIds); }
              if (complete) roi[index] = 1; if (flow) flowRoi[index] = 1;
            }
            const native = await snapshot('native', roi, flowRoi);
            effect.setStates([{ componentId: flowId, status: 'inProgress' }]); effect.setEnabled(true); await frames(); const shared = await snapshot('shared-completed', roi, flowRoi);
            effect.setStates([{ componentId: flowId, status: 'completed' }]); await frames(); const allCompleted = await snapshot('all-completed', roi, flowRoi);
            effect.setEnabled(false); await frames(); const off = await snapshot('off', roi, flowRoi);
            rows.push({ epoch: epoch.name, authorAlpha: variant.alpha ?? null, authorMode: variant.kind ?? 'original',
              guaranteedAuthorMaskDiscard: variant.kind === 'MASK' && variant.alpha! * target.color.alpha < .5,
              firstMutation, native, shared, allCompleted, off,
              checks: {
                sharedCompleted: shared.submission.sharedCommands > 0 && shared.submission.completedParameters.every((p: number | null) => p === 0),
                sameCompletedPixels: shared.completedHash === native.completedHash,
                sameId: shared.idHash === native.idHash, sameDepth: shared.depth === native.depth,
                sameIndependent: JSON.stringify(shared.independent) === JSON.stringify(native.independent) && shared.detectionHash === native.detectionHash,
                originalFields: shared.submission.nativeFields && shared.submission.nativeSourceUnchanged,
                allCompletedNative: allCompleted.submission.ownCompletedCommands === 0 && allCompleted.submission.progress.sharedCompletedCommands === 0 && allCompleted.colorHash === native.colorHash,
                offNative: off.submission.ownCompletedCommands === 0 && off.submission.progress.cachedCommands === 0 && off.colorHash === native.colorHash,
              } });
            effect.setStates([{ componentId: flowId, status: 'inProgress' }]); effect.setEnabled(true); await frames();
          }
          variants.push({ variant: variant.name, chosen, flowId, binaryUnchanged: await hash(binary(packed.buffer as ArrayBuffer)) === originalBinHash, rows });
        } finally {
          effect?.dispose(); if (target && !target.isDestroyed() && target.update === recordingUpdate) target.update = originalUpdate;
          remove?.(); display?.dispose(); if (target && !target.isDestroyed()) scene.primitives.remove(target); URL.revokeObjectURL(url);
          scene.logarithmicDepthBuffer = originalLogDepth; await frames();
        }
      }
    } finally {
      scene.postProcessStages.remove(idStage); model.show = originalShow; scene.logarithmicDepthBuffer = originalLogDepth;
      progress.setStates(bindings.map((b: any) => ({ componentId: b.componentId, status: 'pending' }))); progress.setEffectComponentIds(undefined);
      await focus(chosen); renderer.setEnabled(true); await frames();
    }
    return { variants, originalGeometryAndMatrixUnchanged: JSON.stringify(Matrix4.toArray(model.modelMatrix)) === JSON.stringify(originalMatrix),
      originalColorUnchanged: Color.equals(model.color, originalColor), errors: [...errors] };
  } };
}
