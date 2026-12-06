import { BoundingSphere, Cartesian3, Matrix4, ScreenSpaceEventHandler, ScreenSpaceEventType, Transforms,
  type Cesium3DTileset, type Model, type Viewer } from 'cesium';
import { readPlanningCad, type PlanningCadDrawing, type PlanningCadFeature } from '../temporaryWorksCad';
import { pickMachinerySurface } from '../machinerySurfacePicker';
import { readRuntimePipelineBounds } from './runtimeBounds';
import { buildPipelinePlan } from './definition';
import { PipelinePanel } from './panel';
import { PipelineStore } from './store';
import { PipelineScene, preparePipelineNode, type PipelineSceneNode } from './scene';
import { PipelineCollisionClient } from './collisionClient';
import { PIPELINE_COLLISION_LIMITS, type PipelineCollisionInput, type PipelineCollisionResult } from './collisionTypes';
import { PIPELINE_LIMITS, type PipelineContext, type PipelineDraft, type PipelinePlan, type PipelineReference } from './types';

export type PipelinePhotography = { id: string; name: string; tileset: Cesium3DTileset };
export type PipelineModelTarget = { id: string; name: string; model?: Model; version: string };
export type PipelineControllerOptions = {
  viewer: Viewer; root: HTMLElement;
  getContext(): PipelineContext | null;
  getPhotographies(): PipelinePhotography[];
  getModels(): PipelineModelTarget[];
  beginInteractionSession(): () => void;
  onChanged(): void;
  onVisibilityChange(id: string, visible: boolean): void;
  onRequestEdit?(id: string): void;
  toast(message: string, error?: boolean): void;
  store?: PipelineStore;
};
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const abortError = () => new DOMException('管线任务已取消或上下文变化', 'AbortError');
type TaskToken = { controller: AbortController; epoch: number; contextEpoch: number };
const freshDraft = (): PipelineDraft => ({ name: '地下管线', diameterMm: 300, coverDepth: 1.5, color: '#35d7ff' });
export const photographyTransform = (tileset: Cesium3DTileset): number[] => [...Matrix4.toArray(tileset.modelMatrix), ...Matrix4.toArray(tileset.root.transform)];

export class UndergroundPipelinesController {
  readonly panel: PipelinePanel;
  private readonly scene: PipelineScene;
  private readonly store: PipelineStore;
  private readonly collisionClient = new PipelineCollisionClient();
  private context: PipelineContext | null = null;
  private plans: PipelinePlan[] = [];
  private visible: Record<string, boolean> = {};
  private renderErrors = new Map<string, string>();
  private renderedPlans = new Set<string>();
  private draft: PipelineDraft = freshDraft();
  private editing?: PipelinePlan;
  private preview?: PipelinePlan;
  private dirty = false;
  private active = false;
  private disposed = false;
  private busy = false;
  private committing = false;
  private status = '导入 CAD 并选择一条管线，再设置参考标高与管顶埋深。';
  private error = false;
  private drawing?: PlanningCadDrawing;
  private sourceFile?: { fileName: string; sha256: string };
  private epoch = 0;
  private contextEpoch = 0;
  private load?: AbortController;
  private task?: AbortController;
  private handler?: ScreenSpaceEventHandler;
  private releaseInteraction?: () => void;
  private collision?: PipelineCollisionResult;
  private collisionFrame?: Matrix4;
  private checkedSignature?: string;
  private xray = false;
  private readonly events = new AbortController();
  private readonly stopWatching: () => void;
  private watchedAt = 0;
  private identities = new WeakMap<object, number>();
  private identityCounter = 0;

  constructor(private readonly options: PipelineControllerOptions) {
    this.scene = new PipelineScene(options.viewer); this.store = options.store ?? new PipelineStore();
    this.scene.setXray(this.xray);
    this.panel = new PipelinePanel(options.root, {
      onFile: file => { void this.importCad(file); }, onFeature: feature => this.selectFeature(feature),
      onDraftChange: change => this.changeDraft(change), onCoordinates: coordinates => this.changeDraft({ coordinates }),
      onPickReference: id => this.pickReference(id), onAlignReference: () => this.alignReference(),
      onPreview: () => { void this.makePreview(); }, onSave: () => { void this.save(); },
      onCancel: () => this.cancel(), onCheck: () => { void this.checkCollision(); },
      onEdit: id => { if (options.onRequestEdit) options.onRequestEdit(id); else this.editPlan(id); },
      onDelete: id => { void this.removePlan(id); }, onLocate: id => this.locatePlan(id),
      onVisibility: (id, value) => options.onVisibilityChange(id, value),
      onLocateHit: index => this.locateHit(index), onXray: value => { this.xray = value; this.scene.setXray(value); this.render(); },
    });
    // Capture only our active operation; do not consume other modules' Escape.
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || (!this.handler && !this.task)) return;
      event.preventDefault(); event.stopImmediatePropagation(); this.cancel();
    }, { capture: true, signal: this.events.signal });
    window.addEventListener('beforeunload', event => { if (this.dirty || this.busy) { event.preventDefault(); event.returnValue = ''; } }, { signal: this.events.signal });
    this.stopWatching = options.viewer.scene.preUpdate.addEventListener(() => {
      if (performance.now() - this.watchedAt < 500) return; this.watchedAt = performance.now();
      this.synchronize();
    });
    this.render();
  }

  get isPicking(): boolean { return !!this.handler; }
  get isBusy(): boolean { return this.busy; }
  get hasDraft(): boolean { return this.dirty; }
  private contextKey(value: PipelineContext | null) { return value ? JSON.stringify([value.projectId, value.actorId, value.canEdit]) : ''; }
  private assertEdit(): void {
    if (!this.context?.canEdit || this.contextKey(this.context) !== this.contextKey(this.options.getContext())) throw new Error('当前账号没有管线编辑权限，或项目上下文已变化。');
    if (this.load) throw new Error('请等待当前项目管线读取完成后再编辑。');
  }
  private notify(text: string, error = false) { this.status = text; this.error = error; this.render(); }
  private render(): void {
    if (this.disposed) return;
    const incomplete = this.collision && this.collision.status !== 'complete';
    const collisionText = this.collision ? (this.collision.verdict === 'collision' ? `发现 ${this.collision.hits.length} 处疑似碰撞（模型范围重叠）${incomplete ? '；其余范围尚未完成' : ''}`
      : this.collision.verdict === 'clear' ? `本次 ${this.collision.checkedTargets} 个工程模型范围未与管体重叠` : '范围检查未完成，不能判断是否重叠')
      + (this.collision.unresolved.length ? '。' + this.collision.unresolved.map(v => `${v.sourceId}：${v.reason}`).join('；') : '')
      + (this.collision.warnings?.length ? '。范围说明：' + this.collision.warnings.map(v => v.reason).join('；') : '') : '尚未检测；仅检查工程模型范围，不包含摄影地面。';
    this.panel.render({ draft: this.draft, targets: this.options.getPhotographies().map(({ id, name }) => ({ id, name })),
      plans: this.plans, visible: this.visible, busy: this.busy, canEdit: !!this.context?.canEdit && !this.load,
      status: this.status, error: this.error, reference: this.draft.reference,
      collision: { text: collisionText, hits: this.collision?.hits.map(hit => ({ modelName: hit.sourceName, detail: `疑似碰撞 · 模型范围重叠 · ${hit.segmentId}` })) ?? [] },
      canSave: !!this.preview && !this.busy && !!this.context?.canEdit, canCheck: !!this.preview && !this.busy,
      picking: !!this.handler, previewReady: !!this.preview, xray: this.xray, editingId: this.editing?.id, cancelDisabled: this.committing,
    });
  }

  setContext(context: PipelineContext | null): void {
    if (this.disposed || this.contextKey(context) === this.contextKey(this.context)) return;
    this.contextEpoch++; this.load?.abort(); this.cancelTask(); this.endPicking();
    this.context = context ? { ...context } : null; this.plans = []; this.visible = {}; this.renderErrors.clear(); this.renderedPlans.clear();
    this.scene.clear(); this.resetDraft(); this.drawing = undefined; this.sourceFile = undefined;
    this.panel.setDrawing({ features: [], warnings: [] }, '');
    this.notify(context ? '正在读取当前项目的地下管线…' : '当前项目或账号没有模型及资料访问权限。', !context);
    this.options.onChanged();
    if (context) void this.loadPlans(context);
  }
  private async loadPlans(context: PipelineContext): Promise<void> {
    const epoch = this.contextEpoch, task = new AbortController(); this.load = task;
    const isCurrentLoad = () => epoch === this.contextEpoch && !task.signal.aborted && !this.disposed
      && this.contextKey(context) === this.contextKey(this.options.getContext());
    this.render();
    try {
      const listing = await this.store.list(context.projectId, task.signal);
      if (!isCurrentLoad()) return;
      this.plans = listing.plans;
      // Publish saved records immediately, but do not offer locate until their
      // scene resource exists. Long restores must not hide completed pipelines.
      this.options.onChanged();
      for (const plan of this.plans) {
        if (!isCurrentLoad()) return;
        try {
          if (!this.scene.canFit(plan, plan.id)) throw new Error('累计显示顶点超过预算，本方案已保存但暂未载入。');
          const node = await preparePipelineNode(plan, plan.id, task.signal);
          if (!isCurrentLoad()) { node.primitive.destroy(); return; }
          this.scene.put(node); this.renderedPlans.add(plan.id); this.scene.setVisible(plan.id, this.visible[plan.id] ?? true);
        } catch (error) { if (task.signal.aborted) return; this.renderErrors.set(plan.id, message(error)); }
        this.options.onChanged();
      }
      if (!isCurrentLoad()) return;
      this.notify(this.renderErrors.size ? `已读取 ${this.plans.length} 条管线，${this.renderErrors.size} 条显示未完成；详见对象目录。`
        : `已读取 ${this.plans.length} 条管线。导入图纸可建立新管线。`, this.renderErrors.size > 0);
      this.options.onChanged();
    } catch (error) { if (isCurrentLoad()) this.notify(`管线资料读取失败：${message(error)}`, true); }
    finally {
      if (this.load === task) {
        this.load = undefined;
        const current = this.options.getContext();
        if (this.contextKey(context) !== this.contextKey(current)) this.setContext(current);
        else { this.render(); this.options.onChanged(); }
      }
    }
  }
  open(): void { this.active = true; this.setContext(this.options.getContext()); this.render(); }
  /** Read-only leave check: no old editor is closed until every guard has agreed. */
  canLeave(): boolean {
    if (this.busy) { this.options.toast('管线任务正在执行，请先完成或点击取消。', true); return false; }
    if (!this.dirty && !this.handler) return true;
    return window.confirm('地下管线还有未保存的修改。是否放弃本次修改并离开？');
  }
  leave(): void { if (!this.active && !this.dirty && !this.handler && !this.task) return; this.active = false; this.cancelTask(); this.endPicking(); this.resetDraft(); this.render(); }
  private resetDraft(): void {
    this.draft = freshDraft(); this.editing = undefined; this.preview = undefined; this.dirty = false;
    this.collision = undefined; this.checkedSignature = undefined; this.scene.remove('preview');
  }
  private invalidatePreview(): void {
    this.cancelTask(); this.preview = undefined; this.collision = undefined; this.checkedSignature = undefined;
    this.scene.remove('preview'); this.dirty = true;
  }
  private changeDraft(change: Partial<PipelineDraft>): void {
    try { this.assertEdit(); if (this.busy) return;
      this.draft = { ...this.draft, ...change }; this.invalidatePreview(); this.render();
    } catch (error) { this.notify(message(error), true); }
  }
  private async importCad(file: File): Promise<void> {
    let token: TaskToken | undefined;
    try { this.assertEdit(); if (this.busy) return;
      if (file.size > PIPELINE_LIMITS.fileBytes) throw new Error('CAD 文件超过 80 MB，本次未读取。');
      if (this.dirty && !window.confirm('导入另一张图纸会清除未保存的管线草稿，是否继续？')) return;
      this.endPicking(); token = this.startTask('正在读取 CAD 图纸…');
      try {
        const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer()); this.assertTask(token);
        const drawing = await readPlanningCad(file, token.controller.signal); this.assertTask(token);
        if (drawing.features.length > PIPELINE_LIMITS.importFeatures || drawing.features.reduce((sum, feature) => sum + feature.points.length, 0) > PIPELINE_LIMITS.importPoints)
          throw new Error('图纸线条或顶点超过预览预算，请在 CAD 中仅保留目标管线图层后重新导入。');
        this.resetDraft(); this.drawing = drawing;
        this.sourceFile = { fileName: file.name, sha256: [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('') };
        this.panel.setDrawing(drawing, file.name); this.dirty = true;
        this.notify(`已读取 ${file.name}，请在图纸中点选一条管线。${drawing.warnings.join('；')}`);
      } finally { this.finishTask(token); }
    } catch (error) { this.taskError(error, token); }
  }
  private selectFeature(feature: PlanningCadFeature | undefined): void {
    if (this.busy || !this.context?.canEdit || !this.sourceFile) return;
    const source = feature ? { ...this.sourceFile, parserVersion: 1 as const, feature: structuredClone(feature) } : undefined;
    this.changeDraft({ source });
  }
  private alignReference(): void {
    const first = this.draft.source?.feature.points[0], ref = this.draft.reference;
    if (!first || !ref) { this.notify('请先选择图线并拾取摄影参考点，再对齐图线起点。', true); return; }
    const old = this.draft.coordinates;
    this.changeDraft({ coordinates: { mode: 'local', referenceX: first.x, referenceY: first.y, longitude: ref.longitude, latitude: ref.latitude,
      rotation: old?.mode === 'local' ? old.rotation : 0, unit: old?.mode !== 'geographic' ? old?.unit ?? 'm' : 'm', axisOrder: old?.axisOrder ?? 'eastNorth' } });
    this.notify('已将所选图线起点对齐摄影参考点；请核对 CAD 单位、XY 顺序和旋转角。');
  }
  private pickReference(id: string): void {
    try {
      this.assertEdit(); if (this.busy) return; this.endPicking();
      const target = this.options.getPhotographies().find(item => item.id === id);
      if (!target || target.tileset.isDestroyed() || !target.tileset.show) throw new Error('请先选择并显示用于拾取的倾斜摄影模型。');
      const transform = photographyTransform(target.tileset), contextEpoch = this.contextEpoch;
      this.releaseInteraction = this.options.beginInteractionSession();
      this.handler = new ScreenSpaceEventHandler(this.options.viewer.canvas);
      this.handler.setInputAction((event: { position: import('cesium').Cartesian2 }) => {
        try {
          this.assertEdit();
          if (contextEpoch !== this.contextEpoch || this.options.getPhotographies().find(item => item.id === id)?.tileset !== target.tileset
            || JSON.stringify(photographyTransform(target.tileset)) !== JSON.stringify(transform)) throw new Error('摄影模型或位置已变化，请重新拾取。');
          const picked = pickMachinerySurface(this.options.viewer, event.position, [{ kind: 'photogrammetry', resource: target.tileset, visible: true }]);
          if (!picked) { this.notify('这里没有所选摄影模型的可靠表面点，请重新点击；不会使用地形或椭球代替。', true); return; }
          const reference: PipelineReference = { longitude: picked.longitude, latitude: picked.latitude, height: picked.height,
            modelId: target.id, modelName: target.name, transform, pickedAt: new Date().toISOString() };
          this.endPicking(); this.changeDraft({ reference }); this.notify(`参考点椭球高 ${reference.height.toFixed(3)} m。请输入从该标高到管顶的埋深。`);
        } catch (error) { this.endPicking(); this.notify(message(error), true); }
      }, ScreenSpaceEventType.LEFT_CLICK);
      this.notify('请点击所选倾斜摄影模型表面；Esc 取消本次拾取。');
    } catch (error) { this.endPicking(); this.notify(message(error), true); }
  }
  private endPicking(): void {
    if (this.handler) { this.handler.destroy(); this.handler = undefined; }
    const release = this.releaseInteraction; this.releaseInteraction = undefined; release?.();
  }
  private referenceCurrent(reference: PipelineReference): boolean {
    const target = this.options.getPhotographies().find(item => item.id === reference.modelId);
    return !!target && !target.tileset.isDestroyed() && JSON.stringify(photographyTransform(target.tileset)) === JSON.stringify(reference.transform);
  }
  private async makePreview(): Promise<void> {
    let token: TaskToken | undefined;
    try {
      this.assertEdit(); if (this.busy) return; this.endPicking();
      if (!this.draft.reference || !this.referenceCurrent(this.draft.reference)) throw new Error('摄影参考已卸载或位置变化，请重新拾取参考标高。');
      const plan = buildPipelinePlan(this.draft, { id: this.editing?.id ?? this.preview?.id ?? crypto.randomUUID(), projectId: this.context!.projectId,
        revision: (this.editing?.revision ?? 0) + 1, createdAt: this.editing?.createdAt });
      if (!this.scene.canFit(plan, 'preview')) throw new Error('管线显示顶点超过预算，请缩小路线或移除部分管线。');
      token = this.startTask('正在生成圆管预览…'); let node: PipelineSceneNode | undefined;
      try {
        node = await preparePipelineNode(plan, 'preview', token.controller.signal); this.assertTask(token);
        this.scene.put(node); node = undefined; this.preview = plan; this.collision = undefined; this.checkedSignature = undefined;
        this.notify(`圆管预览已生成：外径 ${plan.diameterMm} mm，管顶 ${(plan.reference.height - plan.coverDepth).toFixed(3)} m。尚未保存。`);
        this.scene.locate('preview');
      } finally { if (node && !node.primitive.isDestroyed()) node.primitive.destroy(); this.finishTask(token); }
      if (this.preview === plan) await this.checkCollision();
    } catch (error) { this.taskError(error, token); }
  }
  private async save(): Promise<void> {
    let token: TaskToken | undefined;
    try {
      this.assertEdit(); if (this.busy || !this.preview) return;
      if (!this.referenceCurrent(this.preview.reference)) throw new Error('摄影参考已变化，保存前请重新拾取并生成。');
      if (this.collision?.verdict === 'collision' && !window.confirm('管线与模型范围重叠，存在疑似碰撞。是否仍保存用于复核？')) return;
      if ((!this.collision || this.collision.status !== 'complete') && !window.confirm('碰撞检测尚未完成，是否保存方案？保存后碰撞仍需复核。')) return;
      const plan = this.preview, expected = this.editing?.revision ?? 0; token = this.startTask('正在保存管线…');
      let node: PipelineSceneNode | undefined;
      try {
        node = await preparePipelineNode(plan, plan.id, token.controller.signal); this.assertTask(token);
        this.committing = true; this.render();
        let saved: PipelinePlan;
        try { saved = await this.store.upsert(this.context!.projectId, plan, expected, token.controller.signal); }
        catch (error) {
          this.assertTask(token);
          // A disconnected response does not imply an atomic server write rolled back.
          const fresh = await this.store.list(this.context!.projectId, token.controller.signal); this.assertTask(token);
          const committed = fresh.plans.find(item => item.id === plan.id && item.revision === plan.revision
            && JSON.stringify({ ...item, updatedAt: plan.updatedAt }) === JSON.stringify(plan));
          if (!committed) throw error;
          saved = committed;
        }
        this.assertTask(token);
        this.plans = [...this.plans.filter(item => item.id !== saved.id), saved];
        this.editing = saved; this.preview = undefined; this.dirty = false; this.renderErrors.delete(saved.id); this.renderedPlans.delete(saved.id);
        node.plan = saved; this.scene.remove('preview');
        try { this.scene.put(node); node = undefined; this.renderedPlans.add(saved.id); this.scene.setVisible(saved.id, this.visible[saved.id] ?? true); }
        catch (error) { this.renderErrors.set(saved.id, message(error)); }
        this.notify(this.renderErrors.has(saved.id) ? '管线已保存，但显示失败；原始资料已保留，请刷新后重试。'
          : '管线已保存。碰撞结果仅代表本次模型状态，重新编辑或模型移动后需要复核。', this.renderErrors.has(saved.id)); this.options.onChanged();
      } finally { if (node && !node.primitive.isDestroyed()) node.primitive.destroy(); this.finishTask(token); }
    } catch (error) { this.taskError(error, token, '保存未确认，草稿保留；重试前会检查修订：'); }
  }
  editPlan(id: string): boolean {
    try { this.assertEdit(); } catch (error) { this.notify(message(error), true); return false; }
    if (this.busy) return false;
    const plan = this.plans.find(item => item.id === id); if (!plan) return false;
    if (this.dirty && !this.canLeave()) return false;
    this.cancelTask(); this.endPicking(); this.resetDraft(); this.editing = plan;
    this.draft = { name: plan.name, diameterMm: plan.diameterMm, coverDepth: plan.coverDepth, color: plan.color,
      source: structuredClone(plan.source), coordinates: structuredClone(plan.coordinates), reference: structuredClone(plan.reference) };
    this.sourceFile = { fileName: plan.source.fileName, sha256: plan.source.sha256 };
    this.drawing = { features: [plan.source.feature], warnings: [] }; this.panel.setDrawing(this.drawing, plan.source.fileName);
    this.notify(this.referenceCurrent(plan.reference) ? '已载入保存参数；修改后请重新预览与检测。' : '摄影参考已卸载或位置变化，现有管线保持不动；编辑前请重新拾取参考。', !this.referenceCurrent(plan.reference));
    return true;
  }
  async removePlan(id: string, confirmed = false): Promise<boolean> {
    let token: TaskToken | undefined;
    try {
      this.assertEdit(); if (this.busy) throw new Error('请先结束当前管线任务。');
      const plan = this.plans.find(item => item.id === id); if (!plan) return false;
      if (this.editing?.id === id && this.dirty && !this.canLeave()) return false;
      if (!confirmed && !window.confirm(`删除地下管线“${plan.name}”？原始 CAD 和摄影模型不会删除。`)) return false;
      token = this.startTask('正在删除管线…');
      try {
        this.committing = true; this.render();
        try { await this.store.remove(this.context!.projectId, id, plan.revision, token.controller.signal); }
        catch (error) {
          this.assertTask(token); const fresh = await this.store.list(this.context!.projectId, token.controller.signal); this.assertTask(token);
          if (fresh.plans.some(item => item.id === id)) throw error;
        }
        this.assertTask(token);
        this.scene.remove(id); this.plans = this.plans.filter(item => item.id !== id); delete this.visible[id]; this.renderErrors.delete(id); this.renderedPlans.delete(id);
        if (this.editing?.id === id) this.resetDraft(); this.notify('已删除管线，原始图纸与模型保留。'); this.options.onChanged(); return true;
      } finally { this.finishTask(token); }
    } catch (error) { this.taskError(error, token, '删除未确认，请刷新记录核对：'); return false; }
  }
  getDisplayItems() { return this.plans.map(plan => ({ id: plan.id, name: plan.name, visible: this.visible[plan.id] ?? true,
    available: this.renderedPlans.has(plan.id) && !this.renderErrors.has(plan.id), detail: this.renderErrors.get(plan.id) ?? (!this.renderedPlans.has(plan.id) ? '正在载入管线…' : `外径 ${plan.diameterMm} mm · 管顶埋深 ${plan.coverDepth} m · 碰撞需复核${this.referenceCurrent(plan.reference) ? '' : ' · 参考需复核'}`) })); }
  setPlanVisible(id: string, visible: boolean): void { if (this.visible[id] === visible) return; this.visible[id] = visible; this.scene.setVisible(id, visible); this.render(); }
  locatePlan(id: string): void { this.scene.locate(id); }
  setPresentationVisible(value: boolean | undefined): void { this.scene.setPresentationVisible(value); }
  getPresentationBounds() { return this.scene.getPresentationBounds(); }
  get loadingPlans(): boolean { return !!this.load; }

  private modelSignature(): string {
    return JSON.stringify(this.options.getModels().map(({ id, version, model }) => {
      if (!model || model.isDestroyed()) return [id, version, 'unloaded'];
      if (!this.identities.has(model)) this.identities.set(model, ++this.identityCounter);
      return [id, version, this.identities.get(model), model.ready, Matrix4.toArray(model.modelMatrix), model.scale, model.maximumScale];
    }));
  }
  synchronize(): void {
    if (this.disposed) return; this.setContext(this.options.getContext());
    if (this.checkedSignature && this.checkedSignature !== this.modelSignature()) {
      if (!this.committing) this.cancelTask(); this.collision = undefined; this.checkedSignature = undefined;
      this.notify('工程模型已移动、卸载或更新，原碰撞结果已失效，请重新检测。', true);
    }
    if (!this.committing && this.active && this.draft.reference && !this.referenceCurrent(this.draft.reference) && (this.preview || this.handler)) {
      this.endPicking(); this.invalidatePreview(); this.notify('摄影参考已改变，已有保存管线保持原位，请重新拾取参考点。', true);
    }
  }
  private async checkCollision(): Promise<void> {
    if (this.busy || !this.preview || !this.context) return;
    const plan = this.preview, token = this.startTask('正在检查工程模型范围…');
    try {
      const targets = this.options.getModels(), signature = this.modelSignature(); this.checkedSignature = signature;
      const world = plan.path.map(p => Cartesian3.fromDegrees(p.longitude, p.latitude, p.height));
      const frame = Transforms.eastNorthUpToFixedFrame(world[0]), inverse = Matrix4.inverseTransformation(frame, new Matrix4());
      const local = world.map(point => Matrix4.multiplyByPoint(inverse, point, new Cartesian3()));
      const input: PipelineCollisionInput = { worldToLocal: Matrix4.toArray(inverse), sources: [], unresolved: [], totalTargets: targets.length,
        segments: local.slice(1).map((point, index) => ({ id: `管段 ${index + 1}`, a: [local[index].x, local[index].y, local[index].z], b: [point.x, point.y, point.z], radius: plan.diameterMm / 2000 })) };
      if (!targets.length) { input.totalTargets = 1; input.unresolved!.push({ sourceId: 'scope:no-models', reason: '当前没有可检测的工程模型资料；没有进行空场景安全判定。' }); }
      let boxesRead = 0;
      for (const target of targets) {
        this.assertTask(token);
        if (signature !== this.modelSignature()) throw abortError();
        if (!target.model || target.model.isDestroyed() || !target.model.ready) { input.unresolved!.push({ sourceId: target.id, reason: `${target.name}：模型尚未载入或几何未就绪。` }); continue; }
        try {
          const bounds = await readRuntimePipelineBounds(target.model, { signal: token.controller.signal,
            limits: { maxBoxes: PIPELINE_COLLISION_LIMITS.maxBoxes - boxesRead },
            onProgress: text => { if (this.ownsTask(token)) this.notify(`${target.name}：${text}`); } });
          this.assertTask(token); boxesRead += bounds.boxes.length;
          input.sources.push({ id: target.id, name: target.name, ...bounds });
        } catch (error) {
          if (token.controller.signal.aborted) throw abortError();
          input.unresolved!.push({ sourceId: target.id, reason: `${target.name}：${message(error)}` });
        }
      }
      this.assertTask(token);
      const result = await this.collisionClient.run(input, { signal: token.controller.signal,
        onProgress: progress => { if (this.ownsTask(token)) this.notify(progress.message); } });
      this.assertTask(token); if (signature !== this.modelSignature()) throw abortError();
      this.collision = result; this.collisionFrame = frame;
      this.notify(result.verdict === 'collision' ? '发现疑似碰撞：管体与工程模型范围重叠，请定位复核。'
        : result.verdict === 'clear' ? '本次检测的模型范围未与管体重叠。' : '模型范围检查未完成，请查看未检测原因。', result.verdict !== 'clear');
    } catch (error) {
      if (!this.ownsTask(token)) return;
      if (token.controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        if (this.task === token.controller) this.notify('检测已取消或模型状态变化；没有保留过期碰撞结论。');
      } else this.notify(`碰撞检测失败：${message(error)}；不能判断无碰撞。`, true);
      this.collision = undefined; this.checkedSignature = undefined;
    } finally { this.finishTask(token); }
  }
  private locateHit(index: number): void {
    const hit = this.collision?.hits[index]; if (!hit || !this.collisionFrame) return;
    const point = Matrix4.multiplyByPoint(this.collisionFrame, Cartesian3.fromArray(hit.pointOnObstacle), new Cartesian3());
    void this.options.viewer.camera.flyToBoundingSphere(new BoundingSphere(point, Math.max(3, hit.radiusMeters * 8)), { duration: .8 });
  }
  private startTask(status: string) {
    this.cancelTask(); const controller = new AbortController(); this.task = controller; this.busy = true;
    const token = { controller, epoch: this.epoch, contextEpoch: this.contextEpoch }; this.notify(status); return token;
  }
  private ownsTask(token: TaskToken): boolean { return !this.disposed && token.epoch === this.epoch && token.contextEpoch === this.contextEpoch; }
  private taskError(error: unknown, token?: TaskToken, prefix = ''): void {
    if (token && !this.ownsTask(token)) return;
    if (!(error instanceof DOMException && error.name === 'AbortError')) this.notify(prefix + message(error), true);
  }
  private assertTask(token: TaskToken): void {
    if (this.disposed || token.controller.signal.aborted || token.epoch !== this.epoch || token.contextEpoch !== this.contextEpoch
      || this.contextKey(this.context) !== this.contextKey(this.options.getContext())) throw abortError();
  }
  private finishTask(token: { controller: AbortController }): void { if (this.task === token.controller) { this.task = undefined; this.busy = false; this.committing = false; this.render(); } }
  private cancelTask(): void { this.epoch++; this.task?.abort(); this.task = undefined; this.busy = false; this.committing = false; }
  cancel(): void {
    if (this.committing) { this.notify('保存或删除已提交，正在确认结果；此时不能将请求当作已撤销。'); return; }
    if (this.busy || this.handler) { this.cancelTask(); this.endPicking(); this.notify('已取消当前操作，原有保存管线保持不变。'); return; }
    if (this.dirty && !window.confirm('放弃本次未保存的管线修改？')) return;
    this.resetDraft(); this.notify('已清除编辑草稿，保存管线不受影响。');
  }
  suspendExternalSceneEffects(): () => void { if (!this.committing) this.cancelTask(); this.endPicking(); return this.scene.suspend(); }
  destroy(): void {
    if (this.disposed) return; this.disposed = true; this.contextEpoch++; this.load?.abort(); this.cancelTask(); this.endPicking();
    this.events.abort(); this.stopWatching(); this.collisionClient.dispose(); this.scene.destroy(); this.panel.dispose();
  }
}
