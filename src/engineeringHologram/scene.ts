import { Cartesian3, Color, ColorBlendMode, CustomDataSource, HeightReference, LabelStyle, Matrix4, Model, PolylineArrowMaterialProperty, Quaternion, ShadowMode, type Viewer } from 'cesium';
import { engineeringWorldFromGltf } from '../engineeringComponents/projectionPose';
import { EngineeringProgressRenderAdapter, type EngineeringProgressEntry } from '../engineeringComponents/progressRenderAdapter';
import type { EngineeringHologramProgress } from './types';
import type { DimensionAnnotationValue, HologramDisplayValue } from '../constructionProgress/types';
import type { PreparedHologram } from './resources';
import { dimensionLabel, type HologramGeometry, type Vector3 } from './measurements';

export type HologramSceneAnnotation = { componentId: string; key: string; value: DimensionAnnotationValue };
const vector = (values: Vector3) => Cartesian3.fromArray(values);
/** Elevation-ordered levels are presentation groups, never a claim about construction sequence. */
export function hologramOffsets(geometry: HologramGeometry, config: HologramDisplayValue): Map<string, Vector3> {
  const result = new Map<string, Vector3>(), direction = vector(config.direction);
  const magnitude = Cartesian3.magnitude(direction);
  if (![config.distance, config.opacity, config.scale ?? 1, ...config.direction, ...(config.rotation ?? [0, 0, 0])].every(Number.isFinite)
    || !Number.isFinite(magnitude) || magnitude <= 0 || !Number.isSafeInteger(config.step ?? 1) || (config.step ?? 1) < 0 || (config.step ?? 1) > 10000
    || config.distance < 0 || config.distance > 10000 || config.opacity < 0 || config.opacity > 1 || (config.scale ?? 1) <= 0 || (config.scale ?? 1) > 100) throw new Error('全息展示参数超出范围。');
  if (magnitude > 0) Cartesian3.divideByScalar(direction, magnitude, direction);
  const heights = [...new Set([...geometry.components.values()].map(item => Math.round(item.center[2] * 1000) / 1000))].sort((a, b) => a - b);
  const middle = Math.floor((heights.length - 1) / 2), step = config.step ?? heights.length;
  for (const [id, item] of geometry.components) {
    let factor = 0;
    if (config.mode === 'exploded' && magnitude > 0 && step > 0) {
      if (config.level === 'component') factor = id === config.componentId ? 1 : 0;
      else { const rank = heights.indexOf(Math.round(item.center[2] * 1000) / 1000) - middle;
        factor = Math.sign(rank) * Math.min(Math.abs(rank), step); }
    }
    const amount = config.distance * factor;
    result.set(id, [direction.x * amount, direction.y * amount, direction.z * amount]);
  }
  return result;
}

/** Owns only a separate unit Model and annotation datasource. No original nodes/materials or physical occluders are changed. */
export class HologramScene {
  readonly copy: Model;
  readonly annotations = new CustomDataSource('engineering-hologram-dimensions');
  private disposed = false;
  private suspended = false;
  private config?: HologramDisplayValue;
  private labels: HologramSceneAnnotation[] = [];
  private offsets = new Map<string, Vector3>();
  private stopWatching: () => void;
  private previousPlacement = '';
  private progress?: EngineeringHologramProgress;
  private progressAdapter?: EngineeringProgressRenderAdapter;
  private progressComponents?: readonly EngineeringProgressEntry[];
  private progressAppearance = '';
  private progressSignature = '';
  private progressActive = false;
  private progressFailure?: string;
  private progressReason = '未启用统一施工状态效果，显示常规全息。';
  private constructor(private viewer: Viewer, private original: Model, readonly prepared: PreparedHologram, copy: Model) {
    this.copy = copy;
    void viewer.dataSources.add(this.annotations).then(() => { if (this.disposed) viewer.dataSources.remove(this.annotations, true); });
    this.stopWatching = viewer.scene.preRender.addEventListener(() => {
      if (original.isDestroyed()) { this.dispose(); return; }
      if (!this.config || this.disposed) return;
      const placement = `${Matrix4.toArray(original.modelMatrix).join(',')}|${original.scale}|${original.maximumScale}`;
      if (placement !== this.previousPlacement) { this.previousPlacement = placement; try { this.updatePlacement(); this.updateAnnotations(); } catch { this.dispose(); } }
    });
  }
  static async load(viewer: Viewer, original: Model, prepared: PreparedHologram, signal: AbortSignal): Promise<HologramScene> {
    signal.throwIfAborted();
    if (original.isDestroyed() || !original.ready) throw new Error('关联工程模型尚未就绪。');
    // Verify the borrowed placement supports a static, real-scale model before allocating the copy.
    engineeringWorldFromGltf(original);
    if (original.heightReference !== undefined && original.heightReference !== HeightReference.NONE) throw new Error('全息原位叠加暂不支持地形贴附模型。');
    for (const component of prepared.geometry.components.values()) {
      const node = original.getNode(component.nodeName);
      if (node && !Matrix4.equalsEpsilon(node.matrix, node.originalMatrix, 1e-10)) throw new Error('原工程构件存在独立姿态修改，无法保证源结构准确重合。');
    }
    const url = URL.createObjectURL(new Blob([prepared.bytes], { type: 'model/gltf-binary' }));
    let copy: Model | undefined;
    try {
      copy = await Model.fromGltfAsync({ url, modelMatrix: Matrix4.clone(original.modelMatrix), scale: original.scale,
        maximumScale: original.maximumScale, allowPicking: false, shadows: ShadowMode.DISABLED, enableVerticalExaggeration: false,
        enableDebugWireframe: true, incrementallyLoadTextures: false, color: Color.CYAN.withAlpha(0.5), colorBlendMode: ColorBlendMode.MIX, colorBlendAmount: 0.75 });
      signal.throwIfAborted(); viewer.scene.primitives.add(copy); viewer.scene.requestRender();
      const pendingCopy = copy;
      if (!copy.ready) await new Promise<void>((resolve, reject) => {
        const finish = (error?: unknown) => { clearTimeout(timeout); clearInterval(tick); offReady(); offError(); signal.removeEventListener('abort', onAbort); error ? reject(error) : resolve(); };
        const onAbort = () => finish(signal.reason ?? new DOMException('已取消全息加载', 'AbortError'));
        const offReady = pendingCopy.readyEvent.addEventListener(() => finish());
        const offError = pendingCopy.errorEvent.addEventListener(error => finish(error));
        const timeout = setTimeout(() => finish(new Error('全息模型 GPU 加载超时。')), 60000);
        const tick = setInterval(() => viewer.scene.requestRender(), 50);
        signal.addEventListener('abort', onAbort, { once: true }); if (signal.aborted) onAbort();
      });
      signal.throwIfAborted();
      return new HologramScene(viewer, original, prepared, copy);
    } catch (error) { if (copy && !copy.isDestroyed()) { if (!viewer.scene.primitives.remove(copy)) copy.destroy(); } throw error; }
    finally { URL.revokeObjectURL(url); }
  }
  setDisplay(config: HologramDisplayValue): void {
    if (this.disposed) return;
    this.offsets = hologramOffsets(this.prepared.geometry, config);
    this.config = structuredClone(config);
    const hidden = new Set(config.hiddenComponentIds ?? []);
    for (const [id, component] of this.prepared.geometry.components) {
      const node = this.copy.getNode(component.nodeName); if (!node) throw new Error(`全息副本缺少构件节点：${id}`);
      const translation = Matrix4.multiplyByPointAsVector(component.sourceToParent, vector(this.offsets.get(id)!), new Cartesian3());
      node.matrix = Matrix4.multiply(Matrix4.fromTranslation(translation), component.originalMatrix, new Matrix4());
      node.show = !hidden.has(id);
    }
    this.updateAppearance(); this.copy.debugWireframe = config.wireframe;
    this.updatePlacement(); this.updateVisibility(); this.updateAnnotations(); this.viewer.scene.requestRender();
  }
  /** The source unit stays independent; only this verified copy receives the shared three-state effect. */
  setProgress(value?: EngineeringHologramProgress): void {
    if (this.disposed) return;
    const signature = JSON.stringify([value?.enabled, value?.source, value?.effectUnitId, value?.appearance]);
    if (signature === this.progressSignature && value?.components === this.progress?.components) return;
    this.progress = value; this.progressSignature = signature;
    const unitMatches = !value?.effectUnitId || value.effectUnitId === this.prepared.structure.unitId;
    const enabled = !!value?.enabled && unitMatches;
    if (!enabled || !value) {
      this.progressAdapter?.dispose(); this.progressAdapter = undefined; this.progressComponents = undefined;
      this.progressAppearance = ''; this.progressActive = false; this.progressFailure = undefined;
      this.progressReason = !unitMatches ? '本单元不在当前施工效果范围内，显示常规全息。'
        : value?.source === 'history' && !value.components.length ? '尚未选择有效历史日期，显示常规全息。'
        : '未启用统一施工状态效果，显示常规全息。';
      this.updateAppearance(); this.viewer.scene.requestRender(); return;
    }
    if (this.progressFailure) return; // A failed adapter requires an explicit effect off/on.
    try {
      if (this.progressComponents !== value.components) {
        const states = new Map(value.components.map(item => [item.componentId, item]));
        if (states.size !== value.components.length) throw new Error('施工状态含重复构件，未显示替代状态。');
        const bindings = this.prepared.bindings.bindings.filter(item => this.prepared.geometry.components.has(item.componentId));
        if (bindings.length !== this.prepared.geometry.components.size || !bindings.length) throw new Error('全息实体节点映射不完整。');
        const entries = bindings.map(item => { const state = states.get(item.componentId); if (!state) throw new Error('全息单元缺少完整施工状态，未使用默认状态补齐。'); return state; });
        this.progressAdapter ??= new EngineeringProgressRenderAdapter(this.viewer, this.copy, bindings, { ...value.appearance, onError: message => this.failProgress(message) });
        this.progressAdapter.setStates(entries); this.progressComponents = value.components;
      }
      const appearance = JSON.stringify(value.appearance);
      if (appearance !== this.progressAppearance) { this.progressAdapter!.setAppearance(value.appearance); this.progressAppearance = appearance; }
      this.progressActive = true;
      this.progressReason = (value.source === 'history' ? '历史施工状态' : '当前施工状态') + '：未施工透明、正在施工流动、已完成保留原材质，整体透明度继续生效；关闭统一效果恢复常规全息。';
      this.updateAppearance(); this.updateVisibility(); this.viewer.scene.requestRender();
    } catch (error) { this.failProgress(error instanceof Error ? error.message : String(error)); }
  }
  private failProgress(message: string): void {
    this.progressFailure = message; this.progressActive = false; this.progressReason = message + ' 已恢复常规全息，请关闭后重新开启统一施工效果。';
    this.progressAdapter?.setEnabled(false); this.updateAppearance(); this.viewer.scene.requestRender();
  }
  private updateAppearance(): void {
    if (this.disposed || this.copy.isDestroyed()) return;
    this.copy.color = this.progressActive ? Color.WHITE.withAlpha(this.config?.opacity ?? .5) : Color.CYAN.withAlpha(this.config?.opacity ?? .5);
    this.copy.colorBlendMode = this.progressActive ? ColorBlendMode.HIGHLIGHT : ColorBlendMode.MIX;
    this.copy.colorBlendAmount = this.progressActive ? 0 : .75;
  }
  get progressStats() { return { active: this.progressActive, source: this.progress?.source, reason: this.progressReason, error: this.progressFailure, adapter: this.progressAdapter?.getStats() }; }
  setAnnotations(values: HologramSceneAnnotation[]): void { this.labels = values; this.updateAnnotations(); this.viewer.scene.requestRender(); }
  private updatePlacement(): void {
    if (!this.config || this.original.isDestroyed() || this.disposed) return;
    const geometry = this.prepared.geometry, config = this.config;
    const sourceToModel = Matrix4.multiply(Matrix4.inverse(this.original.modelMatrix, new Matrix4()),
      Matrix4.multiply(Matrix4.fromArray(engineeringWorldFromGltf(this.original)), geometry.sourceToGltf, new Matrix4()), new Matrix4());
    const rotation = config.rotation ?? [0, 0, 0], radians = Math.PI / 180;
    const qz = Quaternion.fromAxisAngle(Cartesian3.UNIT_Z, rotation[0] * radians), qy = Quaternion.fromAxisAngle(Cartesian3.UNIT_Y, rotation[1] * radians), qx = Quaternion.fromAxisAngle(Cartesian3.UNIT_X, rotation[2] * radians);
    const q = Quaternion.multiply(Quaternion.multiply(qz, qy, new Quaternion()), qx, new Quaternion());
    const transform = Matrix4.fromTranslationQuaternionRotationScale(Cartesian3.ZERO, q, Cartesian3.fromElements(config.scale ?? 1, config.scale ?? 1, config.scale ?? 1));
    Matrix4.multiply(Matrix4.fromTranslation(vector(geometry.center)), transform, transform);
    Matrix4.multiply(transform, Matrix4.fromTranslation(Cartesian3.negate(vector(geometry.center), new Cartesian3())), transform);
    Matrix4.multiply(sourceToModel, transform, transform);
    Matrix4.multiply(transform, Matrix4.inverse(sourceToModel, new Matrix4()), transform);
    this.copy.modelMatrix = Matrix4.multiply(this.original.modelMatrix, transform, new Matrix4());
    this.copy.scale = this.original.scale; this.copy.maximumScale = this.original.maximumScale;
  }
  private updateVisibility(): void {
    const visible = !this.disposed && !this.suspended && !!this.config?.visible;
    this.copy.show = visible; this.annotations.show = visible;
    this.progressAdapter?.setEnabled(this.progressActive && visible);
  }
  /** Source-engineering metres transformed exactly once through the copy's own root/axis/placement. */
  worldPosition(componentId: string, position: Vector3): Cartesian3 {
    const offset = this.offsets.get(componentId) ?? [0, 0, 0];
    const point = Cartesian3.fromElements(position[0] + offset[0], position[1] + offset[1], position[2] + offset[2]);
    const matrix = Matrix4.multiply(Matrix4.fromArray(engineeringWorldFromGltf(this.copy)), this.prepared.geometry.sourceToGltf, new Matrix4());
    return Matrix4.multiplyByPoint(matrix, point, new Cartesian3());
  }
  private updateAnnotations(): void {
    if (this.disposed || !this.copy.ready) return;
    this.annotations.entities.removeAll(); const hidden = new Set(this.config?.hiddenComponentIds ?? []);
    for (const annotation of this.labels) {
      const value = annotation.value;
      if (!value.visible || value.deleted || hidden.has(annotation.componentId) || !this.prepared.geometry.components.has(annotation.componentId)) continue;
      const endpoint = this.worldPosition(annotation.componentId, value.leaderEnd ?? value.anchor);
      const anchor = this.worldPosition(annotation.componentId, value.anchor);
      const label = this.worldPosition(annotation.componentId, value.anchor.map((v, axis) => v + value.offset[axis]) as Vector3);
      this.annotations.entities.add({ id: `${annotation.componentId}:${annotation.key}`, position: label,
        label: { text: dimensionLabel(value), font: '14px sans-serif', fillColor: Color.WHITE, outlineColor: Color.BLACK,
          outlineWidth: 3, style: LabelStyle.FILL_AND_OUTLINE, showBackground: true, backgroundColor: Color.fromCssColorString('#09252ddd'), disableDepthTestDistance: Number.POSITIVE_INFINITY },
        ...(value.leader ? { polyline: { positions: [label, anchor, endpoint], width: 3, material: new PolylineArrowMaterialProperty(Color.CYAN), clampToGround: false } } : {}) });
    }
  }
  setSuspended(value: boolean): void { if (this.disposed) return; this.suspended = value; this.updateVisibility(); this.viewer.scene.requestRender(); }
  get isDisposed(): boolean { return this.disposed; }
  dispose(): void {
    if (this.disposed) return; this.disposed = true; this.stopWatching();
    this.progressAdapter?.dispose(); this.progressAdapter = undefined; this.progressComponents = undefined; this.progress = undefined;
    this.viewer.dataSources.remove(this.annotations, true);
    if (!this.copy.isDestroyed() && !this.viewer.scene.primitives.remove(this.copy)) this.copy.destroy();
    this.labels = []; this.offsets.clear(); this.viewer.scene.requestRender();
  }
}
