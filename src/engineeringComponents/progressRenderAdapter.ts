import * as Cesium from 'cesium';
import { SceneMode, type Model, type Viewer } from 'cesium';
import type { EngineeringNodeBinding } from '../../src/engineeringComponents/renderAdapter';

export type EngineeringProgressStatus = 'pending' | 'inProgress' | 'completed';
export type EngineeringProgressAppearance = { pendingOpacity: number; flowSpeed: number; flowIntensity: number; flowWidth: number };
export const DEFAULT_PROGRESS_APPEARANCE: Readonly<EngineeringProgressAppearance> = Object.freeze({ pendingOpacity: 0.35, flowSpeed: 1, flowIntensity: 0.55, flowWidth: 0.22 });
export type EngineeringProgressEntry = { componentId: string; status: EngineeringProgressStatus };
type Source = { sources: string[]; defines: string[]; clone(): Source };
type Program = { id: number; vertexShaderSource: Source; fragmentShaderSource: Source; _attributeLocations: Record<string, number>; allUniforms: unknown; destroy(): void; isDestroyed(): boolean };
type ShadowDerived = { castCommands?: Command[]; castShaderProgramId?: number; [key: string]: unknown };
type PickDerived = { pickCommand: Command; shaderProgramId: number };
type LogDerived = { command: Command; shaderProgramId: number };
type Command = { derivedCommands: { picking?: PickDerived; logDepth?: LogDerived; [key: string]: unknown }; owner: unknown; shaderProgram: Program; renderState: unknown; uniformMap: Record<string, () => unknown>; pass: number; modelMatrix: unknown; boundingVolume: unknown; vertexArray: unknown; [key: string]: unknown };
type ComponentState = { componentId: string; status: EngineeringProgressStatus; inEffect: boolean };
type DerivedRecord = { sourceShader: Program; sourceState: unknown; sourceUniforms: unknown; componentId: string; nativeFlags: boolean; parameters: { x: number; y: number; z: number; w: number }; status: number; command: Command; transparent?: Command };
type CommandRecord = { source: Command; component: ComponentState; cached?: DerivedRecord };
type Frame = { commandList: Command[]; passes: { render?: boolean; pick?: boolean; pickVoxel?: boolean; depth?: boolean }; mode: number };
type Primitive = { drawCommand?: { command: Command; _derivedCommands?: { command: Command; derivedCommand2D?: { command: Command } }[] } };
type Node = { _id: number; children: number[]; runtimePrimitives: Primitive[] };
type Runtime = Omit<Model, 'update'> & { update(frame: Frame): void; _drawCommandsBuilt?: boolean; _sceneGraph?: { _runtimeNodes: (Node | undefined)[] } };
type SDK = { ShadowMap: { createCastDerivedCommand(maps: unknown[], source: Command, dirty: boolean, context: unknown, result?: ShadowDerived): ShadowDerived }; DerivedCommand: { createPickDerivedCommand(scene: unknown, command: Command, context: unknown, result?: PickDerived): PickDerived; createLogDepthCommand(command: Command, context: unknown, result?: LogDerived): LogDerived }; VERSION: string; DrawCommand: { new(options?: object): Command; shallowClone(command: Command): Command }; ShaderProgram: { fromCache(options: object): Program }; RenderState: { getState(state: unknown): Record<string, any>; fromCache(options: object): unknown; removeFromCache(options: object): void }; BlendingState: { ALPHA_BLEND: unknown }; Pass: { TRANSLUCENT: number } };
const sdk = Cesium as unknown as SDK;
const owners = new WeakMap<object, EngineeringProgressRenderAdapter>();
// Only the pinned real DrawCommand uses this byte. The fallback retains public
// accessors for test doubles or any unrecognized renderer implementation.
function nativeFlagStorage(source: Command, target: Command): boolean {
  return sdk.VERSION === '1.144.0' && typeof sdk.DrawCommand === 'function' && source instanceof sdk.DrawCommand && target instanceof sdk.DrawCommand && Number.isInteger(source._flags) && Number.isInteger(target._flags);
}
function copyNativeFlags(source: Command, target: Command) {
  if (target._flags !== source._flags) { target._flags = source._flags; target.dirty = true; }
}
function copyFlagAccessors(source: Command, target: Command) {
  target.castShadows = source.castShadows; target.receiveShadows = source.receiveShadows;
  target.cull = source.cull; target.debugShowBoundingVolume = source.debugShowBoundingVolume;
  target.occlude = source.occlude; target.executeInClosestFrustum = source.executeInClosestFrustum;
  target.pickOnly = source.pickOnly; target.depthForTranslucentClassification = source.depthForTranslucentClassification;
}
/** Copies only to the owned target, preserving all eight native flags. */
export function syncProgressCommandFlags(source: Command, target: Command) {
  if (nativeFlagStorage(source, target)) copyNativeFlags(source, target); else copyFlagAccessors(source, target);
}
const validStatus = (value: unknown): value is EngineeringProgressStatus => value === 'pending' || value === 'inProgress' || value === 'completed';

export function validateProgressAppearance(value: Partial<EngineeringProgressAppearance>, current: EngineeringProgressAppearance = DEFAULT_PROGRESS_APPEARANCE): EngineeringProgressAppearance {
  const next = { ...current, ...value };
  for (const [key, min, max] of [['pendingOpacity', .05, .95], ['flowSpeed', 0, 5], ['flowIntensity', 0, 1], ['flowWidth', .05, .8]] as const) {
    if (!Number.isFinite(next[key]) || next[key] < min || next[key] > max) throw new Error(`施工进度参数 ${key} 必须在 ${min}～${max} 之间。`);
  }
  return { pendingOpacity: next.pendingOpacity, flowSpeed: next.flowSpeed, flowIntensity: next.flowIntensity, flowWidth: next.flowWidth };
}

/** Only this visual program is derived. The native fragment, including authored
 * alpha discard, remains the source for independent engineering depth. */
export function progressFragmentSource(source: Source): Source {
  const fragment = source.clone();
  let changed = 0;
  fragment.sources = fragment.sources.map(code => code.replace(/\blightingStage\(material, attributes\);/g, () => { changed++; return 'engineeringProgressLighting(material, attributes);'; }));
  if (changed !== 1) throw new Error('Cesium 可视材质接口已变化；已保留原模型效果。');
  const helper = `
uniform vec4 u_engineeringProgressParameters;
uniform float u_engineeringProgressStatus;
// Shared vec4: clock, pending opacity, flow intensity, flow width.
// Only the scalar status (-1 pending, 0 completed, 1 flow) changes per draw.
void engineeringProgressLighting(inout czm_modelMaterial material, ProcessedAttributes attributes) {
  lightingStage(material, attributes);
  if (u_engineeringProgressStatus > 0.0) {
    vec3 local = attributes.positionMC;
    float phase = fract((local.z + local.x * 0.55 + local.y * 0.17) * 0.4 - u_engineeringProgressParameters.x * 0.3);
    float band = 1.0 - smoothstep(u_engineeringProgressParameters.w * 0.35, u_engineeringProgressParameters.w, abs(phase - 0.5));
    material.diffuse = mix(material.diffuse, vec3(0.03, 0.83, 1.0), u_engineeringProgressParameters.z * (0.50 + 0.50 * band));
  }
}
`;
  // Insert immediately before ModelFS. Earlier sources define ProcessedAttributes
  // and lightingStage; no global prototype or dependency code is modified.
  const main = fragment.sources.findIndex(code => /\bvoid main\s*\(/.test(code));
  if (main < 0) throw new Error('Cesium 主片元接口已变化；已保留原模型效果。');
  fragment.sources[main] = fragment.sources[main].replace(/\bvoid main\s*\(/, `${helper}\nvoid main(`);
  // Multiply after handleAlpha, so original MASK cutoffs are never altered.
  fragment.sources = fragment.sources.map(code => code.replace(/\bvoid main\s*\(/, 'void engineeringProgressOriginalMain('));
  fragment.sources.push('void main() { engineeringProgressOriginalMain(); if (u_engineeringProgressStatus < 0.0) out_FragColor.a *= u_engineeringProgressParameters.y; }');
  return fragment;
}

/** Pinned, per-instance submission adapter for Cesium 1.144. The runtime primitive
 * commands, node transforms, materials, buffers, Model.customShader and the
 * physical-depth adapter are deliberately not changed. Only the commands just
 * submitted by this Model to a normal 3D visual frame are replaced. */
export class EngineeringProgressRenderAdapter {
  private readonly runtime: Runtime;
  private readonly states = new Map<string, ComponentState>();
  private readonly nodeOwners = new Map<number, string>();
  private effectIds?: Set<string>;
  private nativeCommands = new Map<Command, CommandRecord>();
  private commandSentinel?: { primitive: Primitive; command: Command };
  private programs = new Map<Program, Program>();
  // Reused per-frame set, keyed by the exact native shader object. Hidden or
  // effect-excluded flow commands cannot pull completed commands into sharing.
  private readonly submittedFlowPrograms = new Set<Program>();
  private derived = new Map<Command, DerivedRecord>();
  private renderStates = new Map<unknown, { options: object; state: unknown }>();
  private graph?: Runtime['_sceneGraph'];
  private appearance: EngineeringProgressAppearance;
  private enabled = false;
  private requestedEnabled = false;
  private suspensions = 0;
  private disposed = false;
  private failure?: string;
  private timeStart = performance.now();
  private frameTime = 0;
  private readonly pendingParameters = { x: 0, y: -.35, z: 0, w: 0 };
  private readonly flowParameters = { x: 0, y: 1, z: .55, w: .22 };
  private readonly completedParameters = { x: 0, y: 0, z: 0, w: 0 };
  private readonly sharedParameters = { x: 0, y: .35, z: .55, w: .22 };
  // Scratch arrays retain capacity across frames. Only the local count is live;
  // clearDerived releases every retained reference on reset/off/failure/dispose.
  private submittedRecords: CommandRecord[] = [];
  private submittedIndices: number[] = [];
  private replacementIndices: number[] = [];
  private replacementCommands: Command[] = [];
  private dynamicLastFrame = false;
  private readonly originalUpdate: Runtime['update'];
  private readonly ownedUpdate: Runtime['update'];
  private readonly hadOwnUpdate: boolean;
  private attached = false;
  private attachment = 0;
  private releaseFrame?: () => void;
  private releaseWatch?: () => void;
  private stats = { frames: 0, visualCommands: 0, bindingsRebuilt: 0, programsCreated: 0, cpuMilliseconds: 0, nativeIdProgramsReused: 0, nativeShadowCastsRestored: 0, sharedCompletedCommands: 0, submittedFlowShaders: 0 };

  constructor(private readonly viewer: Viewer, model: Model, bindings: readonly EngineeringNodeBinding[], private readonly options: Partial<EngineeringProgressAppearance> & { onError?: (message: string) => void } = {}) {
    this.runtime = model as Runtime; this.appearance = validateProgressAppearance(options); this.updateParameters();
    if (sdk.VERSION !== '1.144.0' || !sdk.DrawCommand?.shallowClone || !sdk.DerivedCommand?.createPickDerivedCommand || !sdk.DerivedCommand?.createLogDepthCommand || !model.ready || model.isDestroyed() || !this.runtime._sceneGraph?._runtimeNodes || typeof this.runtime.update !== 'function') throw new Error('施工进度渲染仅支持已就绪的 Cesium 1.144.0 模型。');
    if (owners.has(model)) throw new Error('该模型已有施工进度效果所有者。');
    const nodes = this.runtime._sceneGraph._runtimeNodes;
    const visit = (index: number, id: string, path = new Set<number>()) => {
      const node = nodes[index];
      if (!Number.isSafeInteger(index) || !node || node._id !== index || path.has(index) || this.nodeOwners.has(index)) throw new Error('施工进度构件节点映射无效或重复。');
      this.nodeOwners.set(index, id); const next = new Set(path).add(index); for (const child of node.children) visit(child, id, next);
    };
    for (const binding of bindings) {
      if (!binding.componentId || this.states.has(binding.componentId) || !binding.nodeIndices.length) throw new Error('施工进度构件 ID 无效或重复。');
      this.states.set(binding.componentId, { componentId: binding.componentId, status: 'pending', inEffect: true }); for (const index of binding.nodeIndices) visit(index, binding.componentId);
    }
    this.originalUpdate = this.runtime.update; this.hadOwnUpdate = Object.hasOwn(this.runtime, 'update');
    this.ownedUpdate = frame => this.update(frame);
    // Disabled construction/state edits reserve this model but install no render
    // wrapper or per-frame listeners. The native update remains exactly native.
    owners.set(model, this);
  }
  private attach() {
    if (this.runtime.update !== this.originalUpdate) throw new Error('模型渲染所有者已变化，不能启用施工进度。');
    this.graph = undefined; this.runtime.update = this.ownedUpdate; this.attached = true;
    const attachment = ++this.attachment;
    const viewer = this.viewer, model = this.runtime;
    this.releaseFrame = viewer.scene.postRender.addEventListener(() => {
      if (!this.attached || attachment !== this.attachment) return;
      if (this.active() && this.dynamicLastFrame && this.appearance.flowSpeed > 0 && this.appearance.flowIntensity > 0) viewer.scene.requestRender();
    });
    this.releaseWatch = viewer.scene.preUpdate.addEventListener(() => {
      if (!this.attached || attachment !== this.attachment) return;
      if (model.isDestroyed()) { this.dispose(); return; }
      if (this.enabled && this.runtime.update !== this.ownedUpdate) this.fail(new Error('模型渲染所有者已变化，施工进度效果已停用。'));
    });
  }
  private detach() {
    // Event removal can be deferred while Cesium is raising that event. Old
    // callbacks are inert even if a fresh attachment is installed this frame.
    this.attached = false;
    this.nativeCommands.clear(); this.commandSentinel = undefined; this.graph = undefined;
    this.stats.visualCommands = 0; this.stats.cpuMilliseconds = 0;
    this.submittedFlowPrograms.clear(); this.stats.sharedCompletedCommands = 0; this.stats.submittedFlowShaders = 0;
    this.releaseFrame?.(); this.releaseFrame = undefined;
    this.releaseWatch?.(); this.releaseWatch = undefined;
    if (!this.runtime.isDestroyed() && this.runtime.update === this.ownedUpdate) {
      if (this.hadOwnUpdate) this.runtime.update = this.originalUpdate;
      else delete (this.runtime as Partial<Runtime>).update;
    }
  }
  private active() { return this.enabled && !this.suspensions && !this.disposed && !this.failure; }
  setStates(entries: readonly EngineeringProgressEntry[]) {
    this.assertAlive();
    for (const entry of entries) if (!this.states.has(entry.componentId) || !validStatus(entry.status)) throw new Error(`施工进度构件或状态无效：${entry.componentId}`);
    for (const entry of entries) this.states.get(entry.componentId)!.status = entry.status;
    this.viewer.scene.requestRender();
  }
  /** Restricts only the visual overlay, never business states, visibility or physical occlusion. */
  setEffectComponentIds(ids: ReadonlySet<string> | undefined) {
    this.assertAlive();
    const next = ids === undefined ? undefined : new Set(ids);
    for (const id of next ?? []) if (!this.states.has(id)) throw new Error(`施工效果范围含未知构件：${id}`);
    for (const component of this.states.values()) component.inEffect = !next || next.has(component.componentId);
    this.effectIds = next; this.dynamicLastFrame = false; this.viewer.scene.requestRender();
  }
  setAppearance(value: Partial<EngineeringProgressAppearance>) { this.assertAlive(); this.appearance = validateProgressAppearance(value, this.appearance); this.updateParameters(); this.viewer.scene.requestRender(); }
  private updateParameters() { this.pendingParameters.y = -this.appearance.pendingOpacity; this.flowParameters.z = this.appearance.flowIntensity; this.flowParameters.w = this.appearance.flowWidth; this.sharedParameters.y = this.appearance.pendingOpacity; this.sharedParameters.z = this.appearance.flowIntensity; this.sharedParameters.w = this.appearance.flowWidth; }
  setEnabled(value: boolean) {
    this.assertAlive(); if (typeof value !== 'boolean') throw new Error('施工进度显示开关无效。');
    // Controllers reconcile visibility each frame. Repeating the same request
    // must neither wake a quiet scene nor rearm a failed GPU adapter.
    if (value === this.requestedEnabled) return;
    this.requestedEnabled = value; this.failure = undefined; this.dynamicLastFrame = false;
    if (value) {
      try { this.attach(); this.enabled = true; }
      catch (error) { this.fail(error); }
    } else { this.enabled = false; this.detach(); this.clearDerived(); }
    this.viewer.scene.requestRender();
  }
  suspend(): () => void { this.assertAlive(); this.suspensions++; this.dynamicLastFrame = false; this.viewer.scene.requestRender(); let done = false; return () => { if (done || this.disposed) return; done = true; this.suspensions--; this.viewer.scene.requestRender(); }; }
  getStats() { return { ...this.stats, enabled: this.active(), disposed: this.disposed, error: this.failure, components: this.states.size, effectComponents: this.effectIds?.size ?? this.states.size, completedSharedProgram: this.stats.sharedCompletedCommands > 0, cachedCommands: this.derived.size, programs: this.programs.size, appearance: { ...this.appearance } }; }
  private assertAlive() { if (this.disposed || this.runtime.isDestroyed()) throw new Error('施工进度渲染对象已释放。'); }
  private fail(error: unknown) { this.failure = error instanceof Error ? error.message : String(error); this.enabled = false; this.dynamicLastFrame = false; this.detach(); this.clearDerived(); try { this.options.onError?.(this.failure); } catch { /* A reporting callback must not interrupt native rendering. */ } }
  private bindCommands() {
    this.clearDerived(); this.nativeCommands.clear(); this.commandSentinel = undefined; this.graph = this.runtime._sceneGraph;
    for (const [index, id] of this.nodeOwners) {
      const node = this.graph?._runtimeNodes[index]; if (!node || node._id !== index) throw new Error('施工进度模型节点已变化。');
      for (const primitive of node.runtimePrimitives) {
        const draw = primitive.drawCommand; if (!draw) continue;
        this.commandSentinel ??= { primitive, command: draw.command };
        const component = this.states.get(id)!;
        this.nativeCommands.set(draw.command, { source: draw.command, component });
        for (const entry of draw._derivedCommands ?? []) { this.nativeCommands.set(entry.command, { source: entry.command, component }); if (entry.derivedCommand2D) this.nativeCommands.set(entry.derivedCommand2D.command, { source: entry.derivedCommand2D.command, component }); }
      }
    }
    this.stats.bindingsRebuilt++;
  }
  private update(frame: Frame) {
    const start = frame.commandList.length, built = this.runtime._drawCommandsBuilt;
    this.originalUpdate.call(this.runtime, frame);
    if (!built) this.graph = undefined;
    this.dynamicLastFrame = false;
    this.submittedFlowPrograms.clear(); this.stats.sharedCompletedCommands = 0; this.stats.submittedFlowShaders = 0;
    if (!this.active() || frame.mode !== SceneMode.SCENE3D || !frame.passes.render || frame.passes.pick || frame.passes.pickVoxel || frame.passes.depth) return;
    const cpuStart = performance.now();
    this.frameTime = (performance.now() - this.timeStart) * .001 * this.appearance.flowSpeed; this.flowParameters.x = this.frameTime; this.sharedParameters.x = this.frameTime;
    const indices = this.replacementIndices, commands = this.replacementCommands;
    const submitted = this.submittedRecords, submittedIndices = this.submittedIndices;
    let submittedCount = 0, replacementCount = 0;
    try {
      // Model.update can reset AND rebuild commands in the same call (e.g.
      // in-place clipping collection edits). Its graph and final built flag
      // then stay unchanged. A runtime primitive survives that whole-model
      // rebuild, while its base command changes; check this constant-time token.
      if (!built || !this.nativeCommands.size || this.graph !== this.runtime._sceneGraph || this.commandSentinel?.primitive.drawCommand?.command !== this.commandSentinel?.command) this.bindCommands();
      // Inspect this Model's actual submission before replacing any command.
      // Only flow submitted in this 3D color frame and inside the effect scope
      // can share a visual program with completed commands. No command is added,
      // culled, reordered or changed on the native model. Scene still owns its
      // later frustum/occlusion tests exactly as for the original submission.
      for (let i = start; i < frame.commandList.length; i++) {
        const record = this.nativeCommands.get(frame.commandList[i]);
        if (!record || !record.component.inEffect) continue;
        submitted[submittedCount] = record; submittedIndices[submittedCount++] = i;
        if (record.component.status === 'inProgress') this.submittedFlowPrograms.add(record.source.shaderProgram);
      }
      let sharedCompletedCommands = 0;
      for (let i = 0; i < submittedCount; i++) {
        const record = submitted[i], status = record.component.status;
        if (status === 'completed') {
          if (!this.submittedFlowPrograms.has(record.source.shaderProgram)) continue;
          sharedCompletedCommands++;
        }
        indices[replacementCount] = submittedIndices[i];
        commands[replacementCount++] = this.command(record, status);
        if (status === 'inProgress') this.dynamicLastFrame = true;
      }
      // No frame entry is touched until every owned command is prepared. A
      // compile/validation failure therefore retains the whole native frame.
      for (let i = 0; i < replacementCount; i++) frame.commandList[indices[i]] = commands[i];
      this.stats.sharedCompletedCommands = sharedCompletedCommands; this.stats.submittedFlowShaders = this.submittedFlowPrograms.size;
      this.stats.frames++; this.stats.visualCommands = replacementCount; this.stats.cpuMilliseconds = performance.now() - cpuStart;
    } catch (error) { this.fail(error); }
  }
  private command(record: CommandRecord, status: EngineeringProgressStatus): Command {
    const source = record.source, componentId = record.component.componentId;
    let cached = record.cached;
    if (!cached || cached.sourceShader !== source.shaderProgram || cached.sourceState !== source.renderState || cached.sourceUniforms !== source.uniformMap) {
      let program = this.programs.get(source.shaderProgram);
      if (!program) {
        const original = source.shaderProgram;
        program = sdk.ShaderProgram.fromCache({ context: (this.viewer.scene as unknown as { context: unknown }).context, vertexShaderSource: original.vertexShaderSource,
          fragmentShaderSource: progressFragmentSource(original.fragmentShaderSource), attributeLocations: original._attributeLocations });
        try { void program.allUniforms; } catch (error) { program.destroy(); throw error; }
        this.programs.set(original, program); this.stats.programsCreated++;
      }
      const command = sdk.DrawCommand.shallowClone(source);
      command.shaderProgram = program;
      const entry = { sourceShader: source.shaderProgram, sourceState: source.renderState, sourceUniforms: source.uniformMap, componentId, nativeFlags: nativeFlagStorage(source, command), parameters: this.pendingParameters, status: -1, command, transparent: undefined as Command | undefined };
      command.uniformMap = { ...source.uniformMap, u_engineeringProgressParameters: () => this.sharedParameters, u_engineeringProgressStatus: () => entry.status };
      this.seedNativePicking(source, command);
      this.preserveNativeShadowCast(source, command);
      cached = entry; record.cached = cached; this.derived.set(source, cached);
    }
    cached.status = status === 'pending' ? -1 : status === 'inProgress' ? 1 : 0;
    cached.parameters = status === 'pending' ? this.pendingParameters : status === 'inProgress' ? this.flowParameters : this.completedParameters;
    let result = cached.command;
    if (status === 'pending' && source.pass !== sdk.Pass.TRANSLUCENT) {
      if (!cached.transparent) {
        let state = this.renderStates.get(source.renderState);
        if (!state) { const options = sdk.RenderState.getState(source.renderState); options.depthMask = false; options.cull.enabled = false; options.blending = sdk.BlendingState.ALPHA_BLEND; state = { options, state: sdk.RenderState.fromCache(options) }; this.renderStates.set(source.renderState, state); }
        cached.transparent = sdk.DrawCommand.shallowClone(result); cached.transparent.pass = sdk.Pass.TRANSLUCENT; cached.transparent.renderState = state.state;
        this.seedNativePicking(source, cached.transparent);
        this.preserveNativeShadowCast(source, cached.transparent);
      }
      result = cached.transparent;
    }
    // Native wrappers mutate transforms/flags between frames without rebuilding.
    // Explicit properties keep this hot path monomorphic. Dynamic-key writes
    // to Cesium getters/setters cost tens of milliseconds on 25k primitives.
    result.modelMatrix = source.modelMatrix; result.boundingVolume = source.boundingVolume;
    result.orientedBoundingBox = source.orientedBoundingBox; result.vertexArray = source.vertexArray;
    result.count = source.count; result.offset = source.offset; result.instanceCount = source.instanceCount;
    if (cached.nativeFlags) copyNativeFlags(source, result); else copyFlagAccessors(source, result);
    return result;
  }
  /** Cesium also executes a pick-ID pass during ordinary color frames when a
   * selection post-process is present. Seed only our OWN picking derivatives
   * from the native material, so the visual alpha multiplier is never run in
   * that ID pass. Cesium's pinned derived cache preserves the seeded shader and
   * render state under our visual shader ID when it refreshes transforms.
   * The source command/derived objects are never written or aliased. */
  private seedNativePicking(source: Command, target: Command) {
    if (!source.pickId) return;
    const context = (this.viewer.scene as unknown as { context: unknown }).context;
    const seed = (native: Command, visual: Command) => {
      const picking = sdk.DerivedCommand.createPickDerivedCommand(this.viewer.scene, native, context);
      picking.shaderProgramId = visual.shaderProgram.id;
      visual.derivedCommands.picking = picking;
      this.stats.nativeIdProgramsReused++;
    };
    seed(source, target);
    const nativeLog = sdk.DerivedCommand.createLogDepthCommand(source, context);
    const visualLog = sdk.DerivedCommand.createLogDepthCommand(target, context);
    target.derivedCommands.logDepth = visualLog;
    seed(nativeLog.command, visualLog.command);
  }
  /** Scene rebuilds shadow casts from submitted visual commands, including on
   * every shadow-map dirty epoch. Pending transparency must not change the
   * original opaque/MASK pass or physical face culling. Intercept only our own
   * derived cache assignment, and keep a separate native cache that Cesium's
   * subsequent shallowClone cannot overwrite. No source command is patched. */
  private preserveNativeShadowCast(source: Command, target: Command) {
    const scene = this.viewer.scene as unknown as { context: unknown; _frameState?: { shadowState?: { shadowsEnabled: boolean; shadowMaps: unknown[]; lastDirtyTime: number } } };
    let current: ShadowDerived | undefined, native: ShadowDerived | undefined, epoch: number | undefined;
    let maps: unknown[] = [];
    Object.defineProperty(target.derivedCommands, 'shadows', {
      configurable: true, enumerable: true,
      get: () => current,
      set: (value: ShadowDerived | undefined) => {
        current = value;
        const state = scene._frameState?.shadowState;
        if (!value?.castCommands || !source.castShadows || !state?.shadowsEnabled) return;
        const dirty = !native || epoch !== state.lastDirtyTime || maps.length !== state.shadowMaps.length || maps.some((map, i) => map !== state.shadowMaps[i]);
        native = sdk.ShadowMap.createCastDerivedCommand(state.shadowMaps, source, dirty, scene.context, native);
        epoch = state.lastDirtyTime; maps = state.shadowMaps.slice();
        value.castCommands = native.castCommands!.map(command => {
          const own = sdk.DrawCommand.shallowClone(command);
          const execute = command.execute as (this: Command, context: any, passState: unknown) => unknown;
          // Scene selects czm_pass from the visual pending command before cast.
          // Restore the authored pass for this owned cast only, then restore the
          // caller's uniform state even if rendering fails.
          own.execute = function (context: any, passState: unknown) {
            const previous = context.uniformState.pass;
            context.uniformState.updatePass(own.pass);
            try { return execute.call(own, context, passState); }
            finally { context.uniformState.updatePass(previous); }
          };
          return own;
        });
        value.castShaderProgramId = target.shaderProgram.id;
        this.stats.nativeShadowCastsRestored += value.castCommands.length;
      },
    });
  }
  private clearDerived() {
    for (const record of this.nativeCommands.values()) record.cached = undefined;
    this.submittedRecords.length = 0; this.submittedIndices.length = 0;
    this.derived.clear(); this.replacementIndices.length = 0; this.replacementCommands.length = 0;
    this.submittedFlowPrograms.clear(); this.stats.sharedCompletedCommands = 0; this.stats.submittedFlowShaders = 0;
    for (const program of this.programs.values()) if (!program.isDestroyed()) program.destroy();
    for (const state of this.renderStates.values()) sdk.RenderState.removeFromCache(state.options);
    this.programs.clear(); this.renderStates.clear();
  }
  dispose() {
    if (this.disposed) return; this.disposed = true; this.enabled = false;
    this.detach();
    if (owners.get(this.runtime) === this) owners.delete(this.runtime);
    this.clearDerived(); this.nativeCommands.clear(); this.commandSentinel = undefined; this.states.clear(); this.nodeOwners.clear(); this.effectIds = undefined;
    if (!this.viewer.isDestroyed()) this.viewer.scene.requestRender();
  }
}
