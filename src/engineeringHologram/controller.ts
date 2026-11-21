import type { DimensionAnnotation, DimensionAnnotationValue, HologramDisplayConfig, HologramResource } from '../constructionProgress/types';
import { automaticAnnotation, type AutomaticDimension } from './measurements';
import { EngineeringHologramPanel } from './panel';
import { createHologramPreviewDocument } from './preview';
import { HologramRequestError, HologramResourceCache, hologramRequest, readVerifiedHologramAsset, type HologramResourcesResponse } from './resources';
import { HologramScene, type HologramSceneAnnotation } from './scene';
import { defaultHologramDisplay, hologramBindingKey, type EngineeringHologramBinding, type EngineeringHologramOptions } from './types';

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const annotationKey = (componentId: string, key: string) => JSON.stringify([componentId, key]);
/** Frontend owner for audited display records and disposable, isolated unit geometry. */
export class EngineeringHologramController {
  readonly panel: EngineeringHologramPanel;
  private binding?: EngineeringHologramBinding;
  private loading?: AbortController;
  private externalAbort?: () => void;
  private generation = 0;
  private cache = new HologramResourceCache();
  private scene?: HologramScene;
  private resources: HologramResourcesResponse = { resources: [], availableUnits: [] };
  private resource?: HologramResource;
  private unitId?: string;
  private componentId?: string;
  private measurementKey = 'axisX';
  private configRecord?: HologramDisplayConfig;
  private config = defaultHologramDisplay();
  private annotations = new Map<string, DimensionAnnotation>();
  private drafts = new Map<string, DimensionAnnotationValue>();
  private configReason = '';
  private annotationReason = '';
  private busy = false;
  private message = '请在已登记的工程模型中选择结构单元。';
  private disposed = false;
  private renderedProgressMessage?: string;
  private suspensions = 0;
  private commandKeys = new Map<string, string>();
  private watch: ReturnType<typeof setInterval>;

  constructor(private options: EngineeringHologramOptions) {
    this.panel = new EngineeringHologramPanel({
      close: () => this.close(), unit: id => { void this.selectUnit(id); }, bind: () => { void this.bindUnit(); },
      reload: () => { void this.open(this.unitId); }, preview: () => { void this.preview(); },
      config: value => { this.config = value; this.apply(); }, configReason: value => { this.configReason = value; },
      saveConfig: () => { void this.saveConfig(); }, restore: () => { this.config = { ...this.config, mode: 'overlay', step: 0, rotation: [0, 0, 0], scale: 1, hiddenComponentIds: [] }; this.apply(); this.refresh(); },
      component: id => { this.componentId = id; this.config.componentId = id; this.measurementKey = 'axisX'; this.apply(); this.refresh(); },
      measurement: key => { this.measurementKey = key; this.applyAnnotations(); this.refresh(); },
      annotation: value => { this.validateAnnotation(value); if (this.componentId) this.drafts.set(annotationKey(this.componentId, this.measurementKey), value); this.applyAnnotations(); },
      annotationReason: value => { this.annotationReason = value; }, saveAnnotation: () => { void this.saveAnnotation(); },
      automatic: () => { void this.restoreAutomatic(); }, custom: () => this.custom(), removeAnnotation: () => { void this.removeAnnotation(); },
    });
    this.watch = setInterval(() => this.synchronize(), 1000);
  }
  private current(write = false, bindingWrite = false): EngineeringHologramBinding {
    const current = this.options.getBinding();
    if (!current || !current.canView || current.signal?.aborted || current.model.isDestroyed() || !current.model.ready
      || hologramBindingKey(current) !== hologramBindingKey(this.binding ?? null) || current.model !== this.binding?.model) throw new HologramRequestError('工程上下文或权限已经变化，请重新打开全息。', 403);
    if (write && !current.canEdit || bindingWrite && !current.canBindResources) throw new HologramRequestError('当前账户没有此项修改权限。', 403);
    return current;
  }
  private nextLoad(): { signal: AbortSignal; generation: number } {
    this.loading?.abort(); this.loading = new AbortController();
    this.externalAbort?.(); const upstream = this.binding?.signal, abort = () => this.loading?.abort(upstream?.reason);
    if (upstream) { upstream.addEventListener('abort', abort, { once: true }); this.externalAbort = () => upstream.removeEventListener('abort', abort); if (upstream.aborted) abort(); }
    return { signal: this.loading.signal, generation: ++this.generation };
  }
  private live(generation: number): boolean { return !this.disposed && generation === this.generation && !!this.loading && !this.loading.signal.aborted && this.panel.open; }
  async open(requestedUnitId?: string): Promise<void> {
    if (this.disposed) return;
    this.loading?.abort(); this.generation++;
    this.releaseScene(); this.panel.show(); const binding = this.options.getBinding();
    if (!binding?.canView || binding.signal?.aborted || binding.model.isDestroyed()) {
      this.binding = undefined; this.resources = { resources: [], availableUnits: [] }; this.cache.clear();
      this.message = '请先连接并登记有访问权限的工程模型。'; this.refresh(); return;
    }
    if (hologramBindingKey(this.binding ?? null) !== hologramBindingKey(binding)) { this.cache.clear(); this.commandKeys.clear(); this.drafts.clear(); }
    this.binding = binding;
    const id = requestedUnitId ?? binding.selectedUnitId ?? binding.catalog.itemsById.get(binding.selectedComponentId ?? '')?.unitId ?? undefined;
    this.unitId = id; this.componentId = binding.selectedComponentId;
    const task = this.nextLoad(); this.busy = true; this.message = '正在读取已核验结构目录与关联记录…'; this.refresh();
    try {
      const result = await hologramRequest<HologramResourcesResponse>(`/hologram/resources?scopeId=${encodeURIComponent(binding.modelScopeId)}`, binding.projectId, task.signal);
      if (!this.live(task.generation)) return; this.current(); this.resources = result;
      if (!id) { this.message = '当前构件没有独立结构资源，请从已核验目录选择单元。'; return; }
      if (!result.availableUnits.some(unit => unit.unitId === id)) { this.message = `单元 ${id} 没有可用的已核验结构资源。`; return; }
      await this.loadUnit(id, task);
    } catch (error) { this.handle(error); }
    finally { if (this.live(task.generation)) { this.busy = false; this.refresh(); } }
  }
  private async selectUnit(id: string): Promise<void> {
    this.releaseScene(); this.unitId = id || undefined; this.componentId = undefined; this.measurementKey = 'axisX';
    const task = this.nextLoad();
    if (!id) { this.message = '请选择已核验结构单元。'; this.refresh(); return; }
    this.busy = true; this.refresh();
    try { this.current(); await this.loadUnit(id, task); } catch (error) { this.handle(error); }
    finally { if (this.live(task.generation)) { this.busy = false; this.refresh(); } }
  }
  private async loadUnit(id: string, task: { signal: AbortSignal; generation: number }): Promise<void> {
    const binding = this.current(), resource = this.resources.resources.find(item => item.unitId === id);
    this.resource = resource;
    if (!resource) { this.message = `${id} 尚未关联当前工程实体。填写展示配置变更原因后，由管理员点击“关联当前单元”。`; return; }
    if (resource.projectId !== binding.projectId || resource.scopeId !== binding.modelScopeId || resource.assetFingerprint !== binding.assetFingerprint) throw new Error('全息资源作用域不匹配。');
    this.message = `正在核验 ${id} 模型、结构成员与实际顶点…`; this.refresh();
    const [prepared, config, annotations] = await Promise.all([
      this.cache.load(resource, binding.catalog, task.signal),
      hologramRequest<{ config: HologramDisplayConfig | null }>(`/hologram/config?scopeId=${encodeURIComponent(binding.modelScopeId)}&resourceId=${encodeURIComponent(resource.resourceId)}`, binding.projectId, task.signal),
      hologramRequest<{ annotations: DimensionAnnotation[] }>(`/dimensions/annotations?scopeId=${encodeURIComponent(binding.modelScopeId)}`, binding.projectId, task.signal),
    ]);
    if (!this.live(task.generation)) return; this.current();
    const scene = await HologramScene.load(this.options.viewer, binding.model, prepared, task.signal);
    if (!this.live(task.generation)) { scene.dispose(); return; }
    try { this.current(); } catch (error) { scene.dispose(); throw error; }
    for (const [id, geometry] of prepared.geometry.components) {
      const typeName = binding.catalog.itemsById.get(id)?.typeName;
      if (typeName) for (const measurement of geometry.measurements.filter(item => item.method === 'source-axis-aabb')) measurement.label = `${typeName} · 模型${measurement.key.slice(4)}轴向跨度`;
    }
    this.scene = scene; this.configRecord = config.config ?? undefined; this.config = structuredClone(config.config?.value ?? defaultHologramDisplay());
    this.annotations = new Map(annotations.annotations.map(value => [annotationKey(value.componentId, value.measurementKey), value])); this.drafts.clear();
    this.componentId = prepared.geometry.components.has(this.componentId ?? '') ? this.componentId : prepared.structure.componentIds[0];
    this.config.componentId ??= this.componentId; this.measurementKey = 'axisX';
    this.apply(); scene.setSuspended(this.suspensions > 0);
    this.message = `${id} 已核验并加载 ${prepared.structure.componentIds.length} 件。副本与原模型独立；分类尺寸来自实际顶点校验；不可判定项会说明原因。`;
  }
  private context(binding: EngineeringHologramBinding) { return { projectId: binding.projectId, scopeId: binding.modelScopeId, assetFingerprint: binding.assetFingerprint }; }
  private reason(value: string): string { if (!value.trim()) throw new Error('请填写变更原因后保存。'); return value.trim(); }
  private commandKey(payload: unknown): string {
    const hash = JSON.stringify(payload); const existing = this.commandKeys.get(hash); if (existing) return existing;
    const key = crypto.randomUUID(); if (this.commandKeys.size > 64) this.commandKeys.delete(this.commandKeys.keys().next().value!);
    this.commandKeys.set(hash, key); return key;
  }
  private async bindUnit(): Promise<void> {
    if (this.busy) return;
    let operationGeneration = this.generation;
    try {
      const binding = this.current(false, true); if (!this.unitId) throw new Error('请选择结构单元。');
      const body = { ...this.context(binding), unitId: this.unitId, expectedRevision: this.resource?.revision ?? 0, reason: this.reason(this.configReason) };
      const task = this.nextLoad(); operationGeneration = task.generation; this.busy = true; this.refresh();
      const result = await hologramRequest<{ resource: HologramResource }>('/hologram/resources', binding.projectId, task.signal, { ...body, idempotencyKey: this.commandKey(body) });
      if (!this.live(task.generation)) return;
      this.resources.resources = [...this.resources.resources.filter(item => item.unitId !== result.resource.unitId), result.resource];
      this.releaseScene(); await this.loadUnit(result.resource.unitId, task);
      this.message = '资源关联已保存并审计；展示副本已加载。';
    } catch (error) { this.handle(error); }
    finally { if (operationGeneration === this.generation) { this.busy = false; this.refresh(); } }
  }
  private async saveConfig(): Promise<void> {
    if (this.busy) return;
    let operationGeneration = this.generation;
    try {
      const binding = this.current(true); if (!this.resource || !this.scene) throw new Error('请先加载已关联结构。');
      this.apply();
      const body = { ...this.context(binding), resourceId: this.resource.resourceId, expectedRevision: this.configRecord?.revision ?? 0,
        reason: this.reason(this.configReason), value: structuredClone(this.config) };
      const task = this.nextLoad(); operationGeneration = task.generation; this.busy = true; this.refresh();
      const result = await hologramRequest<{ config: HologramDisplayConfig }>('/hologram/config', binding.projectId, task.signal, { ...body, idempotencyKey: this.commandKey(body) });
      if (!this.live(task.generation)) return; this.current(true); this.configRecord = result.config; this.config = structuredClone(result.config.value);
      this.message = `展示配置已保存（修订 ${result.config.revision}），变更已审计。`;
    } catch (error) { this.handle(error); } finally { if (operationGeneration === this.generation) { this.busy = false; this.refresh(); } }
  }
  private selectedAutomatic(): AutomaticDimension | undefined { return this.scene?.prepared.geometry.components.get(this.componentId ?? '')?.measurements.find(item => item.key === this.measurementKey); }
  private annotationValue(): DimensionAnnotationValue | undefined {
    if (!this.componentId) return undefined;
    const key = annotationKey(this.componentId, this.measurementKey), existing = this.drafts.get(key) ?? this.annotations.get(key)?.value;
    if (existing) return existing;
    const measurement = this.selectedAutomatic(); return measurement ? automaticAnnotation(measurement) : undefined;
  }
  private validateAnnotation(value: DimensionAnnotationValue): void {
    if (value.design && (!Number.isFinite(value.design.value) || value.design.value < 0 || !value.design.source.trim())) throw new Error('设计值须为非负数，并填写资料来源。');
    if (value.displayValue !== null && (!Number.isFinite(value.displayValue) || value.displayValue < 0)) throw new Error('展示值必须是有限数值。');
    if ([...value.anchor, ...value.offset, ...(value.leaderEnd ?? value.anchor)].some(number => !Number.isFinite(number) || Math.abs(number) > 1e8)) throw new Error('标注坐标超出范围。');
  }
  private async saveAnnotation(override?: DimensionAnnotationValue): Promise<void> {
    if (this.busy) return;
    let operationGeneration = this.generation;
    try {
      const binding = this.current(true), value = override ?? this.annotationValue();
      if (!this.componentId || !value) throw new Error('请选择有效尺寸或创建自定义标注。');
      if (!override && value.deleted) throw new Error('该标注已删除，请使用“恢复自动并保存”恢复显示。');
      this.validateAnnotation(value); const key = annotationKey(this.componentId, this.measurementKey);
      const body = { ...this.context(binding), componentId: this.componentId, measurementKey: this.measurementKey,
        expectedRevision: this.annotations.get(key)?.revision ?? 0, reason: this.reason(this.annotationReason), value: structuredClone(value) };
      const task = this.nextLoad(); operationGeneration = task.generation; this.busy = true; this.refresh();
      const result = await hologramRequest<{ annotation: DimensionAnnotation }>('/dimensions/annotations', binding.projectId, task.signal, { ...body, idempotencyKey: this.commandKey(body) });
      if (!this.live(task.generation)) return; this.current(true);
      this.annotations.set(key, result.annotation); this.drafts.delete(key);
      if (result.annotation.value.deleted && this.measurementKey.startsWith('custom:')) this.measurementKey = 'axisX';
      this.applyAnnotations();
      this.message = result.annotation.value.deleted
        ? `标注已删除（修订 ${result.annotation.revision}），自动量测、设计值和审计记录均保留。`
        : `标注已保存（修订 ${result.annotation.revision}），自动量测和修改记录均保留。`;
    } catch (error) { this.handle(error); } finally { if (operationGeneration === this.generation) { this.busy = false; this.refresh(); } }
  }
  private async restoreAutomatic(): Promise<void> {
    const measurement = this.selectedAutomatic(), value = this.annotationValue(); if (!measurement || !value) return;
    await this.saveAnnotation({ ...value, deleted: false, visible: value.deleted ? true : value.visible, displayValue: null, automatic: automaticAnnotation(measurement).automatic });
  }
  private custom(): void {
    try { this.current(true); const component = this.scene?.prepared.geometry.components.get(this.componentId ?? ''); if (!component) return;
      this.measurementKey = `custom:${crypto.randomUUID()}`;
      this.drafts.set(annotationKey(component.componentId, this.measurementKey), { displayValue: null, text: '自定义标注', unit: 'm', anchor: [...component.center], offset: [0, 0, 2], leader: true, visible: true });
      this.applyAnnotations(); this.refresh();
    } catch (error) { this.handle(error); }
  }
  private async removeAnnotation(): Promise<void> {
    const value = this.annotationValue();
    if (!value || value.deleted || !this.componentId || (!this.annotations.has(annotationKey(this.componentId, this.measurementKey)) && !this.measurementKey.startsWith('custom:'))) return;
    await this.saveAnnotation({ ...value, deleted: true, visible: false });
  }
  private apply(): void { this.scene?.setDisplay(this.config); this.synchronizeProgress(); this.applyAnnotations(); }
  private synchronizeProgress(binding = this.options.getBinding()): void {
    if (!this.scene) return;
    const progress = binding?.progress, resource = this.resource;
    if (progress && (!resource || progress.projectId !== resource.projectId || progress.modelScopeId !== resource.scopeId
      || progress.assetFingerprint !== resource.assetFingerprint || progress.modelRevision !== resource.sourceModelRevision)) {
      this.scene.setProgress(undefined); this.message = '施工状态与全息资源身份或版本不匹配，已恢复常规全息。'; return;
    }
    this.scene.setProgress(progress);
  }
  private applyAnnotations(): void {
    if (!this.scene) return;
    const annotations = new Map<string, HologramSceneAnnotation>();
    for (const [id, component] of this.scene.prepared.geometry.components) for (const measurement of component.measurements) {
      // Unsaved automatic preview follows only the active measurement. Saved annotations and drafts retain their own layout/visibility.
      if (id === this.componentId && measurement.key === this.measurementKey) annotations.set(annotationKey(id, measurement.key), { componentId: id, key: measurement.key, value: automaticAnnotation(measurement) });
    }
    for (const [key, value] of this.annotations) annotations.set(key, { componentId: value.componentId, key: value.measurementKey, value: value.value });
    for (const [key, value] of this.drafts) { const [componentId, measurementKey] = JSON.parse(key) as [string, string]; annotations.set(key, { componentId, key: measurementKey, value }); }
    this.scene.setAnnotations([...annotations.values()]);
  }
  private async preview(): Promise<void> {
    try {
      this.current(); const resource = this.resource as (HologramResource & { previewUrl?: string; previewSha256?: string }) | undefined;
      if (!resource?.previewUrl || !resource.previewSha256) {
        if (!resource || !this.scene) throw new Error('请先加载已关联的结构单元。');
        this.panel.previewDocument(createHologramPreviewDocument(this.scene.prepared, resource)); return;
      }
      const task = this.nextLoad(); const bytes = await readVerifiedHologramAsset(resource.previewUrl, resource.previewSha256, task.signal, 4 * 1024 * 1024);
      if (this.live(task.generation)) { this.current(); this.panel.previewDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    } catch (error) { this.handle(error); this.refresh(); }
  }
  private handle(error: unknown): void {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    this.message = errorText(error); this.options.toast(this.message, true);
    if (error instanceof HologramRequestError && [401, 403].includes(error.status)) this.close();
  }
  private refresh(): void {
    if (this.disposed) return;
    const catalog = this.binding?.catalog, component = this.scene?.prepared.geometry.components.get(this.componentId ?? '');
    const measurements = new Map((component?.measurements ?? []).map(item => [item.key, item.label]));
    for (const value of this.annotations.values()) if (value.componentId === this.componentId && !value.value.deleted && value.measurementKey.startsWith('custom:')) measurements.set(value.measurementKey, value.value.text ?? '自定义标注');
    for (const [key, value] of this.drafts) { const [id, measurementKey] = JSON.parse(key) as [string, string]; if (id === this.componentId && !value.deleted && measurementKey.startsWith('custom:')) measurements.set(measurementKey, value.text ?? '自定义标注'); }
    const binding = this.options.getBinding(), allowed = hologramBindingKey(binding) === hologramBindingKey(this.binding ?? null) && !!binding?.canView;
    this.renderedProgressMessage = this.scene?.progressStats.reason;
    this.panel.render({ busy: this.busy, message: this.message, canEdit: allowed && !!binding?.canEdit, canBind: allowed && !!binding?.canBindResources, canConfirmDesign: allowed && !!binding?.canConfirmDesign,
      units: this.resources.availableUnits, unitId: this.unitId, resource: this.resource, config: this.config, configReason: this.configReason,
      components: this.scene ? this.scene.prepared.structure.componentIds.map(id => ({ id, name: catalog?.itemsById.get(id)?.name ?? id })) : [],
      progressMessage: this.renderedProgressMessage,
      componentId: this.componentId, measurementKey: this.measurementKey, measurements: [...measurements].map(([key, name]) => ({ key, name })),
      classification: component?.classification, automatic: this.selectedAutomatic(), annotation: this.componentId ? this.annotations.get(annotationKey(this.componentId, this.measurementKey)) : undefined,
      annotationValue: this.annotationValue(), annotationReason: this.annotationReason });
  }
  synchronize(): void {
    // Navigation may hide the controls while the independent scene effect remains active.
    if (this.disposed || (!this.panel.open && !this.scene && !this.loading)) return;
    const binding = this.options.getBinding();
    if (!binding?.canView || binding.signal?.aborted || binding.model.isDestroyed() || binding.model !== this.binding?.model
      || hologramBindingKey(binding) !== hologramBindingKey(this.binding ?? null)) { this.close(); return; }
    const previousMessage = this.message;
    this.synchronizeProgress(binding);
    if (this.binding && (binding.canEdit !== this.binding.canEdit || binding.canBindResources !== this.binding.canBindResources || binding.canConfirmDesign !== this.binding.canConfirmDesign) || previousMessage !== this.message || this.renderedProgressMessage !== this.scene?.progressStats.reason) { this.binding = binding; this.refresh(); }
    if (this.scene?.isDisposed) { this.releaseScene(); this.message = '关联模型已移除，全息资源已释放。'; this.refresh(); }
  }
  suspendExternalSceneEffects(): () => void {
    this.suspensions++; this.scene?.setSuspended(true); let active = true;
    return () => { if (!active) return; active = false; this.suspensions = Math.max(0, this.suspensions - 1); this.scene?.setSuspended(this.suspensions > 0); };
  }
  private releaseScene(): void { this.scene?.dispose(); this.scene = undefined; this.resource = undefined; this.configRecord = undefined; this.annotations.clear(); this.drafts.clear(); }
  close(): void {
    this.loading?.abort(); this.loading = undefined; this.externalAbort?.(); this.externalAbort = undefined; this.generation++;
    this.releaseScene(); this.cache.clear(); this.busy = false; this.panel.hide();
  }
  dispose(): void { if (this.disposed) return; this.close(); this.disposed = true; clearInterval(this.watch); this.commandKeys.clear(); this.panel.dispose(); }
}
