import * as Cesium from 'cesium';
import { Cartesian3, ClippingPlane, ClippingPlaneCollection, Color, DirectionalLight, JulianDate, Matrix4, Model, ShadowMode } from 'cesium';
import { EngineeringProgressRenderAdapter } from '../../src/engineeringComponents/progressRenderAdapter';
import { readGlbJson } from '../../src/engineeringComponents/catalog';

// Isolated acceptance helpers. Source GLB bytes are never written or replaced.
export function createLifecycleChecks(ctx: any) {
  const { viewer, model, adapter, renderer, progress, bindings, bytes, chosen, frames, errors, focus } = ctx;
  const scene = viewer.scene as any, context = scene.context, sdk = Cesium as any;
  const hash = async (value: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', value))].map(v => v.toString(16).padStart(2, '0')).join('');
  const colorHash = () => hash(context.readPixels({ x: 0, y: 0, width: scene.drawingBufferWidth, height: scene.drawingBufferHeight }));
  const setFlow = () => { progress.setStates([{ componentId: chosen, status: 'inProgress' }]); progress.setAppearance({ flowSpeed: 0, flowIntensity: 1 }); progress.setEnabled(true); };

  async function clippingLifecycle() {
    progress.setEnabled(false); await focus(chosen); renderer.setEnabled(true);
    const pickStage = scene.postProcessStages.add(new sdk.PostProcessStage({ name: 'lifecycle-clipping-id', fragmentShader: 'uniform sampler2D colorTexture; in vec2 v_textureCoordinates; void main() { out_FragColor = texture(colorTexture, v_textureCoordinates); }' }));
    pickStage.selected = []; pickStage.enabled = true;
    const old = model.clippingPlanes;
    if (old) throw Error('Lifecycle fixture must own its clipping collection');
    const center = Matrix4.multiplyByPoint(Matrix4.inverse(model.modelMatrix, new Matrix4()), adapter.getComponentBounds(chosen).center, new Cartesian3());
    const first = new ClippingPlane(Cartesian3.UNIT_X, -center.x);
    const second = new ClippingPlane(Cartesian3.UNIT_Z, 1e8);
    const clipping = new ClippingPlaneCollection({ planes: [first], enabled: false, edgeWidth: 0 });
    model.clippingPlanes = clipping;
    const rows: any[] = [];
    try {
      const cases: [string, () => void, boolean][] = [
        ['enabled true in place', () => { clipping.enabled = true; }, true],
        ['add plane in place', () => { clipping.add(second); }, true],
        ['union mode in place', () => { clipping.unionClippingRegions = true; }, true],
        ['remove plane in place', () => { clipping.remove(second); }, true],
        ['plane distance in place', () => { first.distance += adapter.getComponentBounds(chosen).radius * .15; }, false],
        ['enabled false in place', () => { clipping.enabled = false; }, true],
      ];
      for (const [name, mutate, expectsRebuild] of cases) {
        // Reset only BEFORE the operation under test, so each independent case
        // starts with a healthy binding even when an earlier case exposed loss.
        progress.setEnabled(false); model.resetDrawCommands(); setFlow(); await frames();
        const before = progress.getStats(), graph = model._sceneGraph;
        mutate(); await frames();
        const after = progress.getStats(), effectHash = await colorHash(), effectChannels = await clippingChannels();
        const sourceDefines = model._sceneGraph._runtimeNodes.flatMap((n: any) => n?.runtimePrimitives.map((p: any) => p.drawCommand.command.shaderProgram.fragmentShaderSource.defines) ?? []);
        progress.setEnabled(false); await frames(); const nativeHash = await colorHash(), nativeChannels = await clippingChannels();
        rows.push({ name, expectsRebuild, before, after, effectHash, nativeHash, effectChannels, nativeChannels, graphSame: graph === model._sceneGraph,
          collectionEnabled: clipping.enabled, planeCount: clipping.length, sourceDefines });
      }
      return { rows, modelMatrix: Matrix4.toArray(model.modelMatrix), errors: [...errors] };
    } finally { progress.setEnabled(false); model.clippingPlanes = undefined; model.resetDrawCommands(); renderer.setEnabled(false); scene.postProcessStages.remove(pickStage); await frames(); }
  }

  async function clippingChannels() {
    const width = scene.drawingBufferWidth, height = scene.drawingBufferHeight;
    const idFramebuffer = scene._view.sceneFramebuffer.getIdFramebuffer();
    if (!idFramebuffer || !renderer.framebuffer || !renderer.depthTexture) throw Error('Clipping test requires actual picking and independent depth framebuffers');
    const ids = context.readPixels({ framebuffer: idFramebuffer, x: 0, y: 0, width, height });
    const detection = context.readPixels({ framebuffer: renderer.framebuffer, x: 0, y: 0, width, height });
    const idSha256 = await hash(ids), detectionSha256 = await hash(detection), depth = await textureDepthPixels(renderer.depthTexture, true);
    const targets = model._pickIds.filter((p: any) => adapter.componentIdFromPick(p.object) === chosen).map((p: any) =>
      [p.color.red, p.color.green, p.color.blue, p.color.alpha].map((v: number) => Color.floatToByte(v)));
    let point: any, occupied = 0;
    for (let i = 0; i < ids.length; i += 4) if (targets.some((target: number[]) => target.every((v, c) => ids[i + c] === v))) {
      occupied++;
      // A fixed grid avoids selecting a one-pixel silhouette edge.
      const x = (i / 4) % width, y = Math.floor(i / 4 / width);
      if (!point && x % 20 === 0 && y % 20 === 0) point = new sdk.Cartesian2(x * viewer.canvas.clientWidth / width, (height - y - 1) * viewer.canvas.clientHeight / height);
    }
    const pick = point ? adapter.componentIdFromPick(scene.pick(point)) : undefined;
    return { idSha256, detectionSha256, depth, occupied, pick, expectedPick: chosen, stats: renderer.getStats() };
  }

  function materialVariant(kind: string) {
    const doc: any = readGlbJson(bytes);
    for (const material of doc.materials) {
      material.doubleSided = false;
      material.alphaMode = kind === 'synthetic-single-sided-mask' ? 'MASK' : 'OPAQUE';
      if (material.alphaMode === 'MASK') material.alphaCutoff = .5;
      material.pbrMetallicRoughness ??= {};
      material.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, material.alphaMode === 'MASK' ? .25 : 1];
    }
    const json = new TextEncoder().encode(JSON.stringify(doc)), length = Math.ceil(json.length / 4) * 4;
    const original = new Uint8Array(bytes), binary = original.slice(20 + new DataView(bytes).getUint32(12, true));
    const packed = new Uint8Array(20 + length + binary.length), header = new DataView(packed.buffer);
    header.setUint32(0, 0x46546c67, true); header.setUint32(4, 2, true); header.setUint32(8, packed.length, true);
    header.setUint32(12, length, true); header.setUint32(16, 0x4e4f534a, true);
    packed.fill(32, 20, 20 + length); packed.set(json, 20); packed.set(binary, 20 + length);
    return packed;
  }

  async function shadowPixels() {
    const shadow = scene.shadowMap, source = shadow._shadowMapTexture;
    if (!source || shadow.outOfView) return { available: false, outOfView: !!shadow.outOfView, near: shadow._sceneCamera?.frustum.near, far: shadow._sceneCamera?.frustum.far, maximumDistance: shadow.maximumDistance };
    return textureDepthPixels(source, shadow._usesDepthTexture);
  }

  async function textureDepthPixels(source: any, usesDepthTexture: boolean) {
    const width = source.width, height = source.height;
    const texture = new sdk.Texture({ context, width, height, pixelFormat: sdk.PixelFormat.RGBA, pixelDatatype: sdk.PixelDatatype.UNSIGNED_BYTE, sampler: sdk.Sampler.NEAREST });
    const framebuffer = new sdk.Framebuffer({ context, colorTextures: [texture], destroyAttachments: false });
    const renderStateOptions = { viewport: new sdk.BoundingRectangle(0, 0, width, height), depthTest: { enabled: false }, depthMask: false, blending: { enabled: false } };
    const state = sdk.RenderState.fromCache(renderStateOptions);
    const command = context.createViewportQuadCommand(`uniform sampler2D u_shadow; in vec2 v_textureCoordinates;
      void main() { vec4 sampleValue = texture(u_shadow, v_textureCoordinates); float d = ${usesDepthTexture ? 'sampleValue.r' : 'czm_unpackDepth(sampleValue)'};
      out_FragColor = czm_packDepth(d); out_FragColor.a = d < 0.999999 ? 1.0 : 0.0; }`,
      { uniformMap: { u_shadow: () => source }, framebuffer, renderState: state });
    try {
      command.execute(context);
      const pixels = context.readPixels({ framebuffer, x: 0, y: 0, width, height });
      let occupied = 0; for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) occupied++;
      return { available: true, width, height, occupied, sha256: await hash(pixels), depthTexture: usesDepthTexture, glError: context._gl.getError() };
    } finally { command.shaderProgram.destroy(); framebuffer.destroy(); texture.destroy(); sdk.RenderState.removeFromCache(renderStateOptions); }
  }

  async function receiverPixels(receiver: any) {
    const idFramebuffer = scene._view.sceneFramebuffer.getIdFramebuffer();
    const pick = receiver._pickIds?.find((p: any) => p.object.id === 'lifecycle-shadow-receiver');
    if (!idFramebuffer || !pick) throw Error('Receiver pick-ID framebuffer is required for an uncontaminated receiver pixel comparison');
    const width = scene.drawingBufferWidth, height = scene.drawingBufferHeight;
    const ids = context.readPixels({ framebuffer: idFramebuffer, x: 0, y: 0, width, height });
    const colors = context.readPixels({ x: 0, y: 0, width, height });
    const wanted = [pick.color.red, pick.color.green, pick.color.blue, pick.color.alpha].map((v: number) => Color.floatToByte(v));
    const rawMask = new Uint8Array(width * height), mask = new Uint8Array(width * height), selected: number[] = [];
    for (let i = 0; i < ids.length; i += 4) if (wanted.every((v: number, c: number) => ids[i + c] === v)) rawMask[i / 4] = 1;
    // The final post-process samples color textures at the silhouette. Restrict
    // this independent receiver ROI to a four-pixel interior, excluding color
    // filtering from the intentionally different progress material at its edge.
    const inset = 4, stride=width+1, excluded=new Uint32Array((width+1)*(height+1));
    for(let y=0;y<height;y++){let sum=0;for(let x=0;x<width;x++){sum+=rawMask[y*width+x]?0:1;excluded[(y+1)*stride+x+1]=excluded[y*stride+x+1]+sum;}}
    for(let y=inset;y<height-inset;y++)for(let x=inset;x<width-inset;x++){
      const x0=x-inset,y0=y-inset,x1=x+inset+1,y1=y+inset+1;
      const count=excluded[y1*stride+x1]-excluded[y0*stride+x1]-excluded[y1*stride+x0]+excluded[y0*stride+x0];
      if(count===0){const index=y*width+x;mask[index]=1;const i=index*4;selected.push(colors[i],colors[i+1],colors[i+2]);}
    }
    return { pixels: selected.length / 3, insetPixels: inset, fullSquareInset:true, rawMaskSha256: await hash(rawMask), maskSha256: await hash(mask), sha256: await hash(new Uint8Array(selected)) };
  }

  function castState(target: any) {
    const native = target._sceneGraph._runtimeNodes.flatMap((n: any) => n?.runtimePrimitives.map((p: any) => p.drawCommand.command) ?? []);
    const arrays = new Set(native.map((c: any) => c.vertexArray));
    return scene.frameState.commandList.filter((c: any) => arrays.has(c.vertexArray)).map((command: any) => ({
      sourcePass: command.pass, cast: command.castShadows, receive: command.receiveShadows, count: command.count,
      sourceCull: command.renderState.cull.enabled,
      activeCast: command.castShadows ? (command.derivedCommands.shadows?.castCommands ?? []).map((c: any) => ({
        count: c.count, offset: c.offset, cull: c.renderState.cull.enabled, cullFace: c.renderState.cull.face,
        depthMask: c.renderState.depthMask, depthTest: c.renderState.depthTest, polygonOffset: c.renderState.polygonOffset,
        modelMatrix: Matrix4.toArray(c.modelMatrix), vertexArraySame: c.vertexArray === command.vertexArray,
        containsProgressSource: c.shaderProgram.fragmentShaderSource.sources.some((s: string) => s.includes('u_engineeringProgressParameters')),
      })) : [],
    }));
  }

  function sourceCommands(target: any, id: string): any[] {
    const found: any[] = [], visited = new Set<number>(), nodes = target._sceneGraph._runtimeNodes;
    const visit = (index: number) => { if (visited.has(index)) return; visited.add(index); const node = nodes[index];
      if (!node) return; for (const primitive of node.runtimePrimitives) if (primitive.drawCommand?.command) found.push(primitive.drawCommand.command);
      for (const child of node.children) visit(child); };
    for (const index of bindings.find((b: any) => b.componentId === id).nodeIndices) visit(index);
    return found;
  }

  function sharedPair(): { chosen: string; other: string } {
    const byShader = new Map<any, string[]>();
    for (const binding of bindings) for (const shader of new Set(sourceCommands(model, binding.componentId).map(c => c.shaderProgram))) {
      const ids = byShader.get(shader) ?? []; ids.push(binding.componentId); byShader.set(shader, ids);
    }
    const direction = viewer.camera.directionWC, candidates: any[] = [];
    for (const ids of byShader.values()) for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      const left = adapter.getComponentBounds(ids[a]), right = adapter.getComponentBounds(ids[b]); if (!left || !right) continue;
      const delta = Cartesian3.subtract(right.center, left.center, new Cartesian3()), distance = Cartesian3.magnitude(delta);
      const projected = Math.sqrt(Math.max(0, distance * distance - Cartesian3.dot(delta, direction) ** 2));
      if (projected < .01) continue;
      candidates.push({ chosen: ids[a], other: ids[b], score: projected / Math.max(.01, sdk.BoundingSphere.union(left, right).radius) });
    }
    candidates.sort((a, b) => b.score - a.score);
    if (!candidates.length) throw Error('Shared shadow test requires two real components with the same source shader and distinct projected centers');
    return { chosen: candidates[0].chosen, other: candidates[0].other };
  }

  function sharedProof(target: any, effect: any, pair: { chosen: string; other: string }, status: string, variant: string) {
    const list = scene.frameState.commandList;
    const submitted = (id: string) => sourceCommands(target, id).flatMap(source => list.filter((command: any) =>
      command.vertexArray === source.vertexArray && command.modelMatrix === source.modelMatrix && command.count === source.count && command.offset === source.offset
    ).map((command: any) => ({ source, command })));
    const selected = submitted(pair.chosen), other = submitted(pair.other);
    const sameSource = selected.some(a => other.some(b => a.source.shaderProgram === b.source.shaderProgram));
    const otherFlow = other.filter(({ command }) => command.uniformMap.u_engineeringProgressStatus?.() > 0);
    const completed = selected.filter(({ source, command }) => command !== source && command.uniformMap.u_engineeringProgressStatus?.() === 0);
    const completedExactState = completed.every(({ source, command }) => command.pass === source.pass && command.renderState === source.renderState && command.vertexArray === source.vertexArray && command.modelMatrix === source.modelMatrix && command.count === source.count && command.offset === source.offset);
    const sharedVisualProgram = completed.some(a => otherFlow.some(b => a.source.shaderProgram === b.source.shaderProgram && a.command.shaderProgram === b.command.shaderProgram));
    const width = scene.drawingBufferWidth, height = scene.drawingBufferHeight, frame = scene._view.sceneFramebuffer.getIdFramebuffer();
    const ids = new Uint32Array(context.readPixels({ framebuffer: frame, x: 0, y: 0, width, height }).buffer);
    const colors = (id: string) => { const indices = new Set<number>(), nodes = target._sceneGraph._runtimeNodes; const visit = (index: number) => { if (indices.has(index)) return; indices.add(index); for (const child of nodes[index]?.children ?? []) visit(child); }; for (const index of bindings.find((b: any) => b.componentId === id).nodeIndices) visit(index);
      return new Set(target._pickIds.filter((p: any) => indices.has(p.object.detail?.node?._id)).map((p: any) => {
        const c = p.color, bytes = new Uint8Array([c.red, c.green, c.blue, c.alpha].map((v: number) => Color.floatToByte(v))); return new Uint32Array(bytes.buffer)[0]; })); };
    const chosenColors = colors(pair.chosen), otherColors = colors(pair.other); let chosenPixels = 0, otherPixels = 0;
    for (const id of ids) { if (chosenColors.has(id)) chosenPixels++; if (otherColors.has(id)) otherPixels++; }
    const evidence = { ...pair, chosenSubmitted: selected.length, otherSubmitted: other.length, sameSource,
      otherFlowCommands: otherFlow.length, chosenParameters: selected.map(({ command }) => command.uniformMap.u_engineeringProgressStatus?.() ?? null),
      chosenNativeIdentity: selected.every(({ source, command }) => source === command), completedExactState, sharedVisualProgram,
      sharedCompletedCommands: effect.getStats().sharedCompletedCommands, completedDerivedCommands: completed.length, chosenPixels, otherPixels };
    if (!selected.length || !other.length || !sameSource || !otherFlow.length) throw Error('Shared shadow pair not actually submitted: ' + JSON.stringify(evidence));
    if (variant !== 'synthetic-single-sided-mask' && (!chosenPixels || !otherPixels)) throw Error('Shared shadow pair must have nonempty actual ID pixels: ' + JSON.stringify(evidence));
    if (status === 'completed' && (!(evidence.sharedCompletedCommands > 0) || !completed.length || !completedExactState || !sharedVisualProgram)) throw Error('Completed must actually use shared y=0 native-state derivative: ' + JSON.stringify(evidence));
    if (status === 'native' && !evidence.chosenNativeIdentity) throw Error('Native comparison must retain chosen original command');
    return evidence;
  }

  async function shadowLifecycle(options: { refresh?: boolean; shared?: boolean } = {}) {
    progress.setEnabled(false); await focus(chosen); renderer.setEnabled(false);
    const pair = options.shared ? sharedPair() : undefined, selectedId = pair?.chosen ?? chosen;
    const originalVisibility = pair ? bindings.map((b: any) => ({ componentId: b.componentId, ...adapter.getState(b.componentId) })) : undefined;
    if (pair) adapter.applyStates(bindings.map((b: any) => ({ componentId: b.componentId, visible: b.componentId === pair.chosen || b.componentId === pair.other, occlusion: false })));
    const sphere = pair ? sdk.BoundingSphere.union(adapter.getComponentBounds(pair.chosen), adapter.getComponentBounds(pair.other)) : adapter.getComponentBounds(chosen);
    if (pair) {
      const direction = Cartesian3.clone(viewer.camera.directionWC), up = Cartesian3.clone(viewer.camera.upWC);
      viewer.camera.setView({ destination: Cartesian3.subtract(sphere.center, Cartesian3.multiplyByScalar(direction, Math.max(15, sphere.radius * 3.5), new Cartesian3()), new Cartesian3()), orientation: { direction, up } });
      viewer.camera.frustum.near = .5; await frames();
    }
    const configure = (effect: any, status: string, opacity = .35) => {
      if (!pair) { effect.setEnabled(false); if (status !== 'native') { effect.setStates([{ componentId: selectedId, status }]); effect.setAppearance({ pendingOpacity: opacity, flowSpeed: 0 }); effect.setEnabled(true); } return; }
      effect.setStates([{ componentId: pair.other, status: 'inProgress' }, { componentId: pair.chosen, status: status === 'native' ? 'completed' : status }]);
      effect.setEffectComponentIds(new Set(status === 'native' ? [pair.other] : [pair.chosen, pair.other]));
      effect.setAppearance({ pendingOpacity: opacity, flowSpeed: 0 }); effect.setEnabled(true);
    };
    const proof = (target: any, effect: any, status: string, variant: string) => pair ? sharedProof(target, effect, pair, status, variant) : undefined;
    const shadow = scene.shadowMap, oldLight = scene.light, oldShadows = model.shadows, oldEnabled = shadow.enabled, oldSize = shadow.size, oldSoft = shadow.softShadows;
    const oldTime = JulianDate.clone(viewer.clock.currentTime), oldAnimate = viewer.clock.shouldAnimate;
    viewer.clock.shouldAnimate = false; viewer.clock.currentTime = JulianDate.fromIso8601('2026-06-21T04:00:00Z');
    // Fixed directional light and camera. The genuine shadow texture is sampled
    // into an owned color FBO; no shadow algorithm/format is replaced for tests.
    const direction = Cartesian3.normalize(Matrix4.multiplyByPointAsVector(model.modelMatrix, new Cartesian3(.3, -.4, -1), new Cartesian3()), new Cartesian3());
    scene.light = new DirectionalLight({ direction, color: Color.WHITE, intensity: 1 }); shadow.enabled = true; shadow.size = 512;
    const distance = sphere.radius * 2.5;
    const receiverCenter = Cartesian3.add(sphere.center, Cartesian3.multiplyByScalar(direction, distance, new Cartesian3()), new Cartesian3());
    const receiverNormal = Cartesian3.negate(direction, new Cartesian3());
    const right = Cartesian3.normalize(Cartesian3.cross(viewer.camera.upWC, receiverNormal, new Cartesian3()), new Cartesian3());
    const up = Cartesian3.cross(receiverNormal, right, new Cartesian3());
    const rotation = sdk.Matrix3.fromArray([right.x,right.y,right.z,up.x,up.y,up.z,receiverNormal.x,receiverNormal.y,receiverNormal.z]);
    const receiverMatrix = Matrix4.fromRotationTranslation(rotation, receiverCenter);
    const receiver = scene.primitives.add(new sdk.Primitive({
      geometryInstances: new sdk.GeometryInstance({ id: 'lifecycle-shadow-receiver', modelMatrix: receiverMatrix,
        geometry: sdk.BoxGeometry.fromDimensions({ dimensions: new Cartesian3(sphere.radius * 10, sphere.radius * 10, .02), vertexFormat: sdk.PerInstanceColorAppearance.VERTEX_FORMAT }),
        attributes: { color: sdk.ColorGeometryInstanceAttribute.fromColor(Color.fromBytes(210,210,210)) } }),
      appearance: new sdk.PerInstanceColorAppearance({ flat: false, translucent: false, closed: true }),
      shadows: ShadowMode.RECEIVE_ONLY, asynchronous: false,
    }));
    const maskStage = scene.postProcessStages.add(new sdk.PostProcessStage({ name: 'lifecycle-receiver-id', fragmentShader: 'uniform sampler2D colorTexture; in vec2 v_textureCoordinates; void main() { out_FragColor = texture(colorTexture, v_textureCoordinates); }' }));
    maskStage.selected = []; maskStage.enabled = true;
    const rows: any[] = [], refreshCases: any[] = [];
    const authoredMaterials = (readGlbJson(bytes) as any).materials.map((m: any) => ({ doubleSided: m.doubleSided ?? false, alphaMode: m.alphaMode ?? 'OPAQUE', alpha: m.pbrMetallicRoughness?.baseColorFactor?.[3] ?? 1 }));
    try {
      for (const variant of ['original-read-only', 'synthetic-single-sided-opaque', 'synthetic-single-sided-mask']) {
        let target = model, effect = progress, objectUrl: string | undefined;
        if (variant !== 'original-read-only') {
          objectUrl = URL.createObjectURL(new Blob([materialVariant(variant)], { type: 'model/gltf-binary' }));
          target = await Model.fromGltfAsync({ url: objectUrl, modelMatrix: Matrix4.clone(model.modelMatrix), incrementallyLoadTextures: false });
          scene.primitives.add(target); while (!target.ready) await frames();
          for (const b of bindings) target.getNode(b.componentId).show = b.componentId === selectedId || b.componentId === pair?.other;
          model.show = false; effect = new EngineeringProgressRenderAdapter(viewer, target, bindings);
        }
        try {
          const modes = variant === 'original-read-only' ? [ShadowMode.ENABLED, ShadowMode.CAST_ONLY, ShadowMode.RECEIVE_ONLY, ShadowMode.DISABLED] : [ShadowMode.ENABLED];
          for (const shadowMode of modes) {
            target.shadows = shadowMode;
            for (const state of [
              { status: 'native', opacity: .35 }, { status: 'pending', opacity: .05 }, { status: 'pending', opacity: .35 },
              { status: 'pending', opacity: .95 }, { status: 'inProgress', opacity: .35 }, { status: 'completed', opacity: .35 },
            ]) {
              effect.setEnabled(false); configure(effect, state.status, state.opacity);
              await frames();
              const casts = castState(target), image = await colorHash(), receiverImage = await receiverPixels(receiver), pixels = await shadowPixels();
              rows.push({ variant, phase: 'baseline', shadowMode, ...state, shared: proof(target, effect, state.status, variant), progress: effect.getStats(), casts, shadow: pixels, receiver: receiverImage, colorHash: image });
            }
          }
          if (options.refresh) {
            target.shadows = ShadowMode.ENABLED;
            for (const status of (pair ? ['pending', 'inProgress', 'completed'] : ['pending', 'inProgress'])) for (const kind of ['dirtyEpoch', 'lightDirection']) {
              const phase = kind + '-' + status;
              effect.setEnabled(false); shadow.softShadows = false; scene.light.direction = Cartesian3.clone(direction);
              configure(effect, status); await frames();
              const before = { epoch: scene._frameState.shadowState.lastDirtyTime, progress: effect.getStats(), shadow: await shadowPixels() };
              // Mutate while the exact visual command/cache remains enabled.
              // Disabling before the mutation would hide stale cast caches.
              if (kind === 'dirtyEpoch') shadow.softShadows = true;
              else scene.light.direction = Cartesian3.normalize(Matrix4.multiplyByPointAsVector(model.modelMatrix, new Cartesian3(.5, -.1, -1), new Cartesian3()), new Cartesian3());
              await frames();
              const capture = async (state: string) => ({ variant, phase, shadowMode: ShadowMode.ENABLED, status: state, opacity: .35, shared: proof(target, effect, state, variant),
                progress: effect.getStats(), casts: castState(target), shadow: await shadowPixels(), receiver: await receiverPixels(receiver), colorHash: await colorHash() });
              const actual = await capture(status);
              rows.push(actual);
              const after = { epoch: scene._frameState.shadowState.lastDirtyTime, progress: actual.progress, shadow: actual.shadow };
              if (pair) configure(effect, 'native'); else effect.setEnabled(false); await frames();
              rows.push(await capture('native'));
              refreshCases.push({ variant, kind, status, phase, before, after, nativeEpoch: scene._frameState.shadowState.lastDirtyTime });
            }
            scene.light.direction = Cartesian3.clone(direction); shadow.softShadows = oldSoft;
          }
        } finally {
          effect.setEnabled(false);
          if (target !== model) { effect.dispose(); scene.primitives.remove(target); model.show = true; URL.revokeObjectURL(objectUrl!); await frames(); }
        }
      }
      return { rows, refreshCases, sharedPair: pair, authoredMaterials, sourceBytesUnchanged: true, matrix: Matrix4.toArray(model.modelMatrix), errors: [...errors] };
    } finally {
      progress.setEnabled(false); scene.postProcessStages.remove(maskStage); scene.primitives.remove(receiver); model.shadows = oldShadows; scene.light = oldLight; shadow.enabled = oldEnabled; shadow.size = oldSize; shadow.softShadows = oldSoft;
      progress.setEffectComponentIds(undefined); if (originalVisibility) adapter.applyStates(originalVisibility);
      viewer.clock.currentTime = oldTime; viewer.clock.shouldAnimate = oldAnimate; await frames();
    }
  }
  return { clippingLifecycle, shadowLifecycle };
}
