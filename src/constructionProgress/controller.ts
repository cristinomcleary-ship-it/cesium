import type { Model, Viewer } from 'cesium';
import type { EngineeringBusinessBinding, EngineeringComponentsController } from '../engineeringComponents/controller';
import { EngineeringProgressRenderAdapter } from '../engineeringComponents/progressRenderAdapter';
import { ConstructionProgressApi, ProgressApiError } from './api';
import { verifyProgressInstance } from './bindings';
import { ConstructionProgressPanel } from './panel';
import { assertCompleteProgress, buildProgressRows, selectorMembers } from './state';
import type { ConstructionStatus, ProgressComponentState, ProgressCorrectionRequest, ProgressScopesResponse, ProgressSelector, ProgressSnapshot, ProgressSnapshotsResponse, ProgressState, SetProgressRequest } from './types';

type Options = { viewer: Viewer; engineering: EngineeringComponentsController; toast(message: string, error?: boolean): void; openEngineering(): void; openHologram(): void; changed?(): void };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const bindingKey = (binding: EngineeringBusinessBinding | null) => binding ? JSON.stringify([binding.context.projectId, binding.context.actorId ?? null, binding.instance.id, binding.catalog.fingerprint]) : '';
const cancelled = () => new DOMException('工程进度操作已取消', 'AbortError');
/** Independent business state. Never writes component visibility, occlusion or old task-progress records. */
export class ConstructionProgressController {
  readonly panel: ConstructionProgressPanel;
  private binding: EngineeringBusinessBinding | null = null;
  private key = '';
  private api?: ConstructionProgressApi;
  private scopes?: ProgressScopesResponse;
  private current?: ProgressState;
  private snapshot?: ProgressSnapshot;
  private snapshots?: ProgressSnapshotsResponse;
  private historyView: 'original' | 'corrected' = 'corrected';
  private mode: 'current' | 'history' = 'current';
  private effectEnabled = false;
  private effectBeforeHistory = false;
  private selected = new Set<string>();
  private expanded = new Set<string>();
  private search = '';
  private unitId = '';
  private activeGroup?: string;
  private request?: AbortController;
  private visualRequest?: AbortController;
  private eventRequest?: AbortController;
  private eventEpoch = 0;
  private epoch = 0;
  private busy = false;
  private disposed = false;
  private suspensions = 0;
  private pendingJobs?:{reason:string;key:string};
  private pendingWrite?: { signature: string; request: SetProgressRequest | ProgressCorrectionRequest; correction: boolean };
  private renderers = new Map<string, { model: Model; adapter: EngineeringProgressRenderAdapter; scopeId: string; componentIds: ReadonlySet<string> }>();
  private stopBinding: () => void;
  private stopWatching: () => void;
  private focus = () => { if (this.panel.isOpen && !this.busy) void this.load(); };
  constructor(private options: Options) {
    this.panel = new ConstructionProgressPanel({
      close: () => this.close(), connect: () => { this.close(); options.openEngineering(); }, refresh: () => { void this.load(); }, register: scopeId => { void this.register(scopeId); },
      mode: mode => { void this.setMode(mode); }, effect: value => this.setEffect(value), effectScope: () => this.setEffect(this.effectEnabled), appearance: value => { for (const entry of this.renderers.values()) entry.adapter.setAppearance(value); this.options.changed?.(); },
      search: value => { this.search = value; this.refreshRows(); }, unit: value => { this.unitId = value; this.refreshRows(); if(this.panel.effectScope==='unit') this.setEffect(this.effectEnabled); }, target: () => this.refreshRows(), type: () => this.refreshRows(),
      expand: id => { this.expanded.has(id) ? this.expanded.delete(id) : this.expanded.add(id); this.refreshRows(); },
      select: (id, group) => { this.activeGroup = group ? id : undefined; if (!group) options.engineering.selectBusinessComponent(id); this.refreshRows(); void this.loadEvents(); },
      check: (id, group, checked) => { if (!this.binding) return; const members = group ? selectorMembers(this.binding.catalog, { kind: 'group', id }) : [id]; for (const member of members) checked ? this.selected.add(member) : this.selected.delete(member); this.refreshRows(); },
      clearSelection: () => { this.selected.clear(); this.refreshRows(); }, apply: (status, reason) => { void this.write(status, reason); },
      pick: value => { options.engineering.setBusinessPicking(value); this.panel.setPicking(options.engineering.isPicking); }, locate: () => options.engineering.locateBusinessSelection(), hologram: () => options.openHologram(),
      historyView: view => { this.historyView = view; this.snapshot=undefined;this.releaseRenderers();this.eventRequest?.abort();this.eventEpoch++;this.panel.setEvents([]);this.panel.setSnapshotInfo('正在读取所选记录视图。');this.refreshRows();void this.loadSnapshots(); }, snapshot: id => { void this.selectSnapshot(id); },
      retryJobs: reason=>{void this.retryJobs(reason);},
      correct: (status, reason, date) => { void this.write(status, reason, date); },
    });
    this.stopBinding = options.engineering.subscribeBusiness(() => this.synchronize());
    this.stopWatching = options.viewer.scene.preUpdate.addEventListener(() => {
      const binding = options.engineering.businessBinding;
      if (bindingKey(binding) !== this.key) { this.synchronize(); return; }
      for (const [id, entry] of this.renderers) {
        if (entry.model.isDestroyed()) { entry.adapter.dispose(); this.renderers.delete(id); continue; }
        entry.adapter.setEnabled(this.effectEnabled && !this.suspensions && !!binding?.externalEnabled && entry.model.show);
      }
    });
    window.addEventListener('focus', this.focus); this.synchronize();
  }
  get businessContext() {
    const binding = this.options.engineering.businessBinding;
    if (!binding || bindingKey(binding) !== this.key || !this.current || !this.scopes?.capabilities.read) return null;
    const state = this.displayedState(), effectUnitId = this.panel.effectScope === 'unit' ? this.unitId : undefined;
    const matching = !!state && state.scope.scopeId === this.current.scope.scopeId
      && state.scope.assetFingerprint === binding.catalog.fingerprint && state.scope.modelRevision === binding.catalog.revision;
    return { projectId: binding.context.projectId, modelScopeId: this.current.scope.scopeId, assetFingerprint: binding.catalog.fingerprint,
      actorId: binding.context.actorId, catalog: binding.catalog, model: binding.instance.model, instanceId: binding.instance.id,
      selectedComponentId: binding.selectedComponentId ?? undefined,
      selectedUnitId: binding.selectedComponentId ? binding.catalog.itemsById.get(binding.selectedComponentId)?.unitId ?? undefined : this.unitId || undefined,
      canView: true, canEdit: this.scopes.capabilities.hologramWrite, canBindResources: this.scopes.capabilities.register, canConfirmDesign: this.scopes.capabilities.correct,
      progress: { projectId: binding.context.projectId, modelScopeId: this.current.scope.scopeId, assetFingerprint: binding.catalog.fingerprint,
        modelRevision: binding.catalog.revision, components: matching ? state.components : [], source: this.mode, effectUnitId,
        enabled: this.effectEnabled && matching && !this.suspensions && binding.externalEnabled && effectUnitId !== '', appearance: this.panel.appearance } };
  }
  get currentState() { return this.current; }
  get historicalState() { return this.snapshot; }
  get isHistory() { return this.mode === 'history'; }
  get renderStats() { return [...this.renderers].map(([instanceId, entry]) => ({ instanceId, scopeId: entry.scopeId, ...entry.adapter.getStats() })); }
  open() { this.synchronize(); this.panel.open(); if (this.binding && !this.busy) void this.load(); }
  close() {
    this.panel.close(); this.options.engineering.setBusinessPicking(false); this.setEffect(false);
    this.request?.abort(); this.request = undefined; this.epoch++; this.busy = false; this.panel.setBusy(false);
    this.eventRequest?.abort(); this.eventRequest = undefined;
  }
  synchronize() {
    if (this.disposed) return;
    const next = this.options.engineering.businessBinding, nextKey = bindingKey(next), previousSelection = this.binding?.selectedComponentId;
    this.binding = next;
    if (nextKey !== this.key) {
      this.key = nextKey; this.epoch++; this.request?.abort(); this.eventRequest?.abort(); this.releaseRenderers();
      this.current = undefined; this.snapshot = undefined; this.snapshots = undefined; this.scopes = undefined; this.pendingWrite = undefined; this.pendingJobs=undefined;this.panel.setJobs([]);
      this.selected.clear(); this.search = ''; this.unitId = ''; this.activeGroup = undefined; this.mode = 'current'; this.effectEnabled = false;
      this.expanded = new Set(next?.catalog.rootGroupIds ?? []); this.api = next ? new ConstructionProgressApi(next.context.projectId) : undefined;
      this.busy = false; this.panel.setBusy(false); this.panel.setContext(next?.instance.name ?? '', next?.catalog); this.panel.setMode(false); this.panel.setEffect(false);
      this.panel.setRegistration(false, []); this.panel.setEvents([]); this.panel.setSnapshots([], undefined, ''); this.panel.setSnapshotInfo('历史模式只读。'); this.refreshRows();
      this.options.changed?.();
      if (next) void this.load(); else this.panel.message('请先在工程构件中接入已定位模型。');
      return;
    }
    this.panel.setPicking(this.options.engineering.isPicking);
    if (previousSelection !== next?.selectedComponentId) { this.refreshRows(); void this.loadEvents(); }
    this.options.changed?.();
  }
  private check(epoch: number, key: string) { if (this.disposed || epoch !== this.epoch || key !== this.key || key !== bindingKey(this.options.engineering.businessBinding)) throw cancelled(); }
  private async task(action: (signal: AbortSignal, check: () => void) => Promise<void>) {
    if (!this.binding || !this.api || this.disposed || this.busy) return;
    const request = new AbortController(), epoch = ++this.epoch, key = this.key;
    this.request?.abort(); this.request = request; this.busy = true; this.panel.setBusy(true);
    const check = () => { if (request.signal.aborted) throw cancelled(); this.check(epoch, key); };
    let accepted=false;
    try { await action(request.signal, check);check();accepted=true; }
    catch (error) { if ((error as Error)?.name !== 'AbortError' && epoch === this.epoch) {
      if (error instanceof ProgressApiError && [401, 403].includes(error.status)) this.clearRestrictedState();
      this.panel.message(errorText(error), true);
    } }
    finally { if (this.request === request) { this.request = undefined; this.busy = false; this.panel.setBusy(false); } }
    return accepted;
  }
  private clearRestrictedState() {
    this.releaseRenderers(); this.eventRequest?.abort(); this.eventEpoch++;
    this.current=undefined;this.scopes=undefined;this.snapshot=undefined;this.snapshots=undefined;this.pendingWrite=undefined;this.pendingJobs=undefined;this.panel.setJobs([]);
    this.selected.clear();this.effectEnabled=false;this.effectBeforeHistory=false;this.mode='current';
    this.panel.setEffect(false);this.panel.setMode(false);this.panel.setRegistration(false,[]);this.panel.setEvents([]);this.panel.setSnapshots([],undefined,'');this.panel.setSnapshotInfo('历史模式只读。');this.refreshRows();this.options.changed?.();
  }
  private accept(state: ProgressState) {
    const catalog = this.binding!.catalog;
    if (state.scope.projectId !== this.binding!.context.projectId || state.scope.assetFingerprint !== catalog.fingerprint || state.scope.modelRevision !== catalog.revision) throw new Error('进度记录与当前工程模型版本不一致');
    assertCompleteProgress(catalog, state.components); this.current = state;
  }
  private async load() {
    const accepted=await this.task(async (signal, check) => {
      const scopes = await this.api!.scopes(signal); check(); this.scopes = scopes;
      if (!scopes.available || !scopes.capabilities.read) { this.clearRestrictedState(); this.panel.setRegistration(false, [], scopes.capabilities); this.panel.message('工程进度服务当前不可用或没有模型读取权限。', true); return; }
      const match = scopes.bindings.find(item => item.libraryRecordId === this.binding!.instance.id && item.assetFingerprint === this.binding!.catalog.fingerprint);
      this.panel.setRegistration(!!match, scopes.scopes.filter(scope => scope.assetFingerprint === this.binding!.catalog.fingerprint), scopes.capabilities);
      if (!match) { this.clearRestrictedState(); this.scopes=scopes; this.panel.setRegistration(false,scopes.scopes.filter(scope=>scope.assetFingerprint===this.binding!.catalog.fingerprint),scopes.capabilities); this.panel.message('此模型尚未登记工程实体。请选择新建，或关联同一实体的已有登记。'); this.refreshRows(); this.options.changed?.(); return; }
      const state = await this.api!.state(match.scopeId, signal); check(); this.accept(state); this.refreshRows(); this.options.changed?.();
      this.panel.setFooter(`工程时区 ${scopes.timezone} · 当前日期 ${scopes.businessToday} · 进度修订 ${state.scope.scopeRevision}`);
      this.panel.message(this.mode === 'history' ? '当前数据已刷新，历史回看保持只读。' : '施工状态已从项目服务读取。');
      if (this.mode === 'current' && this.effectEnabled) void this.renderCurrent();
    });
    if(accepted&&this.panel.isOpen){if(this.mode==='history'&&!this.busy)await this.loadSnapshots();void this.loadEvents();}
  }
  private async register(scopeId?: string) {
    if (!this.binding || !this.scopes?.capabilities.register) return;
    const accepted=await this.task(async (signal, check) => {
      const scope = scopeId ? this.scopes!.scopes.find(value => value.scopeId === scopeId) : undefined;
      const result = await this.api!.register({ projectId: this.binding!.context.projectId, libraryRecordId: this.binding!.instance.id, assetFingerprint: this.binding!.catalog.fingerprint,
        idempotencyKey: crypto.randomUUID(), ...(scopeId ? { scopeId, expectedScopeRevision: scope?.scopeRevision } : {}) }, signal);
      check(); this.panel.message(`工程实体登记成功：${result.scope.scopeId}`);
    });
    if(accepted&&this.panel.isOpen)await this.load();
  }
  private selector(): ProgressSelector {
    const target = this.panel.target;
    if (target === 'all') return { kind: 'all' };
    if (target === 'unit') { if (!this.unitId) throw new Error('请先选择具体单元'); return { kind: 'unit', id: this.unitId }; }
    if (target === 'group') { if (!this.activeGroup) throw new Error('请点击构件树中的分组名称'); return { kind: 'group', id: this.activeGroup }; }
    if (target === 'type') { if (!this.panel.typeId) throw new Error('请选择构件类型'); return { kind: 'type', id: this.panel.typeId }; }
    const ids = [...this.selected];
    if (!ids.length && this.binding?.selectedComponentId && this.binding.catalog.itemsById.get(this.binding.selectedComponentId)?.kind === 'component') ids.push(this.binding.selectedComponentId);
    if (!ids.length) throw new Error('请先勾选构件，或在三维场景中选择构件');
    return { kind: 'components', ids };
  }
  private async write(status: ConstructionStatus, reason: string, effectiveDate?: string) {
    if (!this.current || !this.binding || !this.scopes || (effectiveDate ? !this.scopes.capabilities.correct : this.mode === 'history' || !this.scopes.capabilities.write)) return;
    if (effectiveDate && !reason) { this.panel.message('历史修正必须填写原因。', true); return; }
    let selector: ProgressSelector; try { selector = this.selector(); if (!selectorMembers(this.binding.catalog, selector).length) throw new Error('目标范围没有实体构件'); } catch (error) { this.panel.message(errorText(error), true); return; }
    const accepted=await this.task(async (signal, check) => {
      let snapshotRevision = 0;
      if (effectiveDate) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || effectiveDate >= this.scopes!.businessToday) throw new Error('请选择已有日终快照的历史日期');
        const snapshots = await this.api!.snapshots('corrected', signal); check();
        const target = snapshots.snapshots.filter(item => item.businessDate === effectiveDate && item.scopeIds.includes(this.current!.scope.scopeId)).sort((a,b)=>b.snapshotRevision-a.snapshotRevision)[0];
        if (!target) throw new Error('该日期没有本工程实体的完整快照，不能补造历史记录'); snapshotRevision = target.snapshotRevision;
      }
      const signature = JSON.stringify([this.key, this.current!.scope.scopeId, selector, status, reason, effectiveDate ?? null]);
      if (this.pendingWrite && this.pendingWrite.signature !== signature) throw new Error('上一笔提交尚未确认，请先以相同内容重试确认结果，再进行其他操作');
      if (!this.pendingWrite) {
        const base = { projectId: this.binding!.context.projectId, scopeId: this.current!.scope.scopeId, assetFingerprint: this.binding!.catalog.fingerprint,
          expectedScopeRevision: this.current!.scope.scopeRevision, idempotencyKey: crypto.randomUUID(), selector, status, ...(reason ? { reason } : {}) };
        this.pendingWrite = { signature, correction: !!effectiveDate, request: effectiveDate ? { ...base, reason, effectiveDate, expectedSnapshotRevision: snapshotRevision } : { ...base, type: 'componentProgress.set' } };
      }
      const pending = this.pendingWrite;
      let result;
      try { result = pending.correction ? await this.api!.correct(pending.request as ProgressCorrectionRequest, signal) : await this.api!.set(pending.request as SetProgressRequest, signal); }
      catch (error) { if (error instanceof ProgressApiError && error.status >= 400 && error.status < 500 && this.pendingWrite===pending) this.pendingWrite = undefined; throw error; }
      check(); this.accept(result.state); this.pendingWrite = undefined; this.refreshRows(); this.options.changed?.();
      this.panel.message(result.noOp ? '目标构件已处于所选状态，本次未重复写入变更。' : `已保存 ${result.changedCount.toLocaleString()} 个构件的${effectiveDate ? '历史修正' : '施工状态'}。`);
      if (this.mode === 'current' && this.effectEnabled) void this.renderCurrent();
    });
    if(accepted&&this.panel.isOpen){if(effectiveDate&&this.mode==='history')await this.loadSnapshots();void this.loadEvents();}
  }
  private displayedState(): ProgressState | undefined { return this.mode === 'history' ? this.snapshot?.scopes.find(scope => scope.scope.scopeId === this.current?.scope.scopeId) : this.current; }
  private refreshRows() {
    this.options.changed?.();
    if (!this.binding) { this.panel.setRows([], { total:0,pending:0,inProgress:0,completed:0 }, '未选择构件', ''); return; }
    if (!this.current) { this.panel.setRows([], { total:0,pending:0,inProgress:0,completed:0 }, '尚无可读取的已登记施工记录', ''); return; }
    if (this.mode === 'history' && !this.snapshot) { this.panel.setRows([], { total:0,pending:0,inProgress:0,completed:0 }, '请选择有效历史日期', ''); return; }
    const state = this.displayedState(), states = new Map<string, ProgressComponentState>(state?.components.map(item => [item.componentId, item]) ?? []);
    const result = buildProgressRows(this.binding.catalog, states, { search:this.search,unitId:this.unitId,expanded:this.expanded,selected:this.selected,activeId:this.activeGroup??this.binding.selectedComponentId });
    let target = ''; try { const count = selectorMembers(this.binding.catalog, this.selector()).length; target = `将修改 ${count.toLocaleString()} 个实体构件；父级统计按子构件实时汇总。`; } catch(error) { target = errorText(error); }
    const selected = this.binding.selectedComponentId;
    this.panel.setRows(result.rows, result.counts, `勾选 ${this.selected.size.toLocaleString()} 件${selected ? '；当前：'+(this.binding.catalog.itemsById.get(selected)?.name??selected) : ''}${this.activeGroup ? '；分组：'+this.binding.catalog.groupsById.get(this.activeGroup)?.name : ''}`,target);
  }
  private async setMode(mode: 'current' | 'history') {
    if (this.busy || mode === this.mode) return;
    if (mode === 'history') this.effectBeforeHistory = this.effectEnabled; else { this.effectEnabled = this.effectBeforeHistory; this.panel.setEffect(this.effectEnabled); }
    this.mode = mode; this.snapshot = undefined; this.releaseRenderers(); this.panel.setMode(mode === 'history'); this.refreshRows(); this.panel.setEvents([]); this.eventRequest?.abort();this.eventEpoch++;
    if (mode === 'history') { this.panel.message('请选择有效历史日期。回看只改变施工状态展示，不修改当前记录。'); await this.loadSnapshots(); }
    else { await this.load(); if (this.effectEnabled) void this.renderCurrent(); }
  }
  private async loadSnapshots() {
    if (!this.current || this.mode !== 'history') return;
    const accepted=await this.task(async (signal, check) => { const [data,tasks] = await Promise.all([this.api!.snapshots(this.historyView, signal),this.api!.snapshotJobs(signal)]); check(); this.snapshots = data;this.panel.setJobs(tasks.jobs);
      if (this.snapshot && !data.snapshots.some(item => item.snapshotId === this.snapshot!.snapshotId)) { this.snapshot = undefined; this.releaseRenderers(); this.refreshRows(); }
      this.panel.setSnapshots(data.snapshots, this.snapshot?.snapshotId, data.businessToday);
      this.panel.setEvents([]);this.eventRequest?.abort();this.eventEpoch++;
      if (!data.snapshots.length) this.panel.setSnapshotInfo(`尚无完整历史日快照。工程时区 ${data.timezone}；日终由服务生成，停机日期在服务恢复后补追。`);
    });
    if(accepted&&this.panel.isOpen)void this.loadEvents();
  }
  private async retryJobs(reason:string){
    if(!this.scopes?.capabilities.register)return;
    if(!reason){this.panel.message('请填写重试原因。',true);return;}
    const key=this.key;const accepted=await this.task(async(signal,check)=>{
      if(this.pendingJobs&&this.pendingJobs.reason!==reason)throw new Error('请先以相同原因重试确认上一笔请求。');
      this.pendingJobs??={reason,key:crypto.randomUUID()};const pending=this.pendingJobs;
      try{const result=await this.api!.retrySnapshotJobs(reason,pending.key,signal);check();this.pendingJobs=undefined;this.panel.message('已重新排队'+result.retried+'项任务；服务会在后续调度中处理。');}
      catch(error){if(error instanceof ProgressApiError&&error.status>=400&&error.status<500&&this.pendingJobs===pending)this.pendingJobs=undefined;throw error;}
    });if(accepted&&key===this.key&&this.panel.isOpen)await this.loadSnapshots();
  }
  private async selectSnapshot(id: string) {
    if(this.busy) { this.panel.setSnapshots(this.snapshots?.snapshots??[],this.snapshot?.snapshotId,this.scopes?.businessToday??'');return; }
    if (!id || this.mode !== 'history') { this.snapshot = undefined; this.releaseRenderers(); this.eventRequest?.abort();this.eventEpoch++;this.panel.setEvents([]);this.panel.setSnapshotInfo('请选择有效历史日期。');this.refreshRows(); return; }
    const expectedKey=this.key;
    await this.task(async (signal, check) => {
      this.snapshot=undefined;this.releaseRenderers();this.eventRequest?.abort();this.eventEpoch++;this.panel.setEvents([]);this.panel.setSnapshotInfo('正在读取所选日期；读取完成前不显示旧日期的状态。');this.refreshRows();
      const selected = this.snapshots?.snapshots.find(item => item.snapshotId === id); if (!selected) throw new Error('历史快照选择已失效，请刷新日期列表');
      const data = await this.api!.snapshot(id, signal); check();
      if (data.projectId !== this.binding!.context.projectId || data.snapshotId !== id) throw new Error('历史快照项目或修订不匹配');
      const state = data.scopes.find(item => item.scope.scopeId === this.current?.scope.scopeId);
      if (!state) throw new Error('此日期当前工程实体尚未登记，无法以今天模型补造历史');
      if (state.scope.assetFingerprint !== this.binding!.catalog.fingerprint || state.scope.modelRevision !== this.binding!.catalog.revision) throw new Error('此日期需要不同版本的模型资源，当前模型不能替代历史版本');
      assertCompleteProgress(this.binding!.catalog, state.components); this.snapshot = data; this.refreshRows();
      this.effectEnabled = true; this.panel.setEffect(true); this.options.changed?.();
      this.panel.setSnapshotInfo(`${data.businessDate} · ${data.timezone} · ${data.view === 'original' ? '当时原始记录' : '更正版'}第${data.snapshotRevision}版 · ${data.memberCount.toLocaleString()}件 / ${data.scopes.length}个工程实体。生成时间 ${data.createdAt}。模型位置仍为当前定位。`,data.businessDate);
      void this.renderStates(data.scopes); this.panel.message('历史快照已读取，三维显示按对应模型版本还原施工状态。');
    });
    if(this.key===expectedKey&&this.mode==='history'&&!this.snapshot){this.panel.setSnapshots(this.snapshots?.snapshots??[],undefined,this.scopes?.businessToday??'');this.panel.setSnapshotInfo('尚未显示有效历史快照，请根据提示重新选择日期。');}
    void this.loadEvents();
  }
  private async loadEvents() {
    this.eventRequest?.abort(); const epoch=++this.eventEpoch; this.panel.setEvents([]);
    if(!this.current||!this.api||!this.binding||!this.panel.isOpen)return;
    const request=new AbortController();this.eventRequest=request;const key=this.key,selected=this.binding.selectedComponentId??undefined,date=this.snapshot?.businessDate,mode=this.mode;
    try { const data=await this.api.history(this.current.scope.scopeId,selected,date,request.signal);
      if(!request.signal.aborted&&epoch===this.eventEpoch&&key===this.key&&mode===this.mode&&date===this.snapshot?.businessDate&&selected===(this.binding?.selectedComponentId??undefined))this.panel.setEvents(data.events);
    } catch(error) { if((error as Error)?.name!=='AbortError'&&epoch===this.eventEpoch&&key===this.key) {
      if(error instanceof ProgressApiError&&[401,403].includes(error.status))this.clearRestrictedState();
      this.panel.setEvents([]);
    } }
  }
  private setEffect(enabled: boolean) {
    this.effectEnabled=enabled; this.panel.setEffect(enabled); this.options.changed?.();
    if(!enabled) { this.releaseRenderers(); return; }
    if(this.mode==='history') { if(this.snapshot) void this.renderStates(this.snapshot.scopes); else this.panel.message('请先选择历史日期。'); }
    else void this.renderCurrent();
  }
  private async renderCurrent() {
    if(!this.current||!this.api||!this.scopes||!this.effectEnabled) return;
    this.visualRequest?.abort();const request=new AbortController();this.visualRequest=request;
    const current=this.current, key=this.key;
    try {
      const loadedIds=new Set(this.options.engineering.getBusinessInstances().map(item=>item.id));
      const scopeIds=new Set(this.scopes.bindings.filter(item=>loadedIds.has(item.libraryRecordId)).map(item=>item.scopeId));
      const states=await Promise.all([...scopeIds].map(id=>id===current.scope.scopeId?Promise.resolve(current):this.api!.state(id,request.signal)));
      if(request.signal.aborted||this.visualRequest!==request||key!==this.key||this.mode!=='current'||!this.effectEnabled)return;
      await this.renderStates(states,request);
    } catch(error) { if(!request.signal.aborted&&this.visualRequest===request&&key===this.key) { if(error instanceof ProgressApiError&&[401,403].includes(error.status))this.clearRestrictedState();else this.releaseRenderers(); this.panel.message(errorText(error),true); } }
  }
  private async renderStates(states: readonly ProgressState[], activeRequest?:AbortController) {
    if(!activeRequest)this.visualRequest?.abort();const request=activeRequest??new AbortController();this.visualRequest=request;const key=this.key;
    const binding=this.binding,registry=this.scopes; if(!binding||!registry||!this.effectEnabled)return;
    const instances=this.options.engineering.getBusinessInstances(), seen=new Set<string>();
    try {
      const effectScope=this.panel.effectScope;
      if(effectScope==='unit'&&!this.unitId){this.releaseRenderers();this.panel.message('请先在查看单元中选择要显示效果的单元。');return;}
      for(const instance of instances) {
        if(request.signal.aborted||this.visualRequest!==request||key!==this.key)throw cancelled();
        if(effectScope==='instance'&&instance.id!==binding.instance.id)continue;
        const registration=registry.bindings.find(item=>item.libraryRecordId===instance.id),state=states.find(item=>item.scope.scopeId===registration?.scopeId);
        if(!registration||!state||instance.model.isDestroyed()||!instance.model.ready) continue;
        if(state.scope.assetFingerprint!==binding.catalog.fingerprint||state.scope.modelRevision!==binding.catalog.revision) throw new Error(`${instance.name}缺少对应历史模型版本，未显示替代状态`);
        assertCompleteProgress(binding.catalog,state.components);
        let entry=this.renderers.get(instance.id);
        if(entry&&entry.model!==instance.model) { entry.adapter.dispose();this.renderers.delete(instance.id);entry=undefined; }
        if(!entry) {
          const mappings=instance.model===binding.instance.model?binding.bindings.filter(item=>binding.catalog.itemsById.get(item.componentId)?.kind==='component'):await verifyProgressInstance(instance,binding.catalog,binding.manifest,request.signal);
          if(request.signal.aborted||key!==this.key||!this.effectEnabled)throw cancelled();
          const adapter=new EngineeringProgressRenderAdapter(this.options.viewer,instance.model,mappings,{...this.panel.appearance,onError:message=>{this.panel.message(message,true);}});
          entry={model:instance.model,adapter,scopeId:registration.scopeId,componentIds:new Set(mappings.map(item=>item.componentId))};this.renderers.set(instance.id,entry);
        }
        entry.adapter.setEffectComponentIds(effectScope==='unit'?new Set([...entry.componentIds].filter(id=>binding.catalog.itemsById.get(id)?.unitId===this.unitId)):undefined);entry.adapter.setStates(state.components.filter(item=>entry!.componentIds.has(item.componentId)));entry.adapter.setEnabled(this.effectEnabled&&!this.suspensions&&binding.externalEnabled&&instance.model.show);seen.add(instance.id);
      }
      if(request.signal.aborted||key!==this.key)throw cancelled();
      for(const [id,entry] of this.renderers)if(!seen.has(id)){entry.adapter.dispose();this.renderers.delete(id);}
      const missing=states.filter(state=>!registry.bindings.some(item=>item.scopeId===state.scope.scopeId&&seen.has(item.libraryRecordId)));
      if(missing.length)this.panel.message(`已还原已加载工程模型；${missing.length}个工程实体尚未加载匹配模型，完整历史记录仍已保留。`);
      this.options.viewer.scene.requestRender();
    } catch(error) { if((error as Error)?.name!=='AbortError'&&!request.signal.aborted&&this.visualRequest===request&&key===this.key){this.releaseRenderers();this.panel.message(errorText(error),true);} }
  }
  private releaseRenderers() { this.visualRequest?.abort();this.visualRequest=undefined;for(const entry of this.renderers.values())entry.adapter.dispose();this.renderers.clear(); }
  suspendExternalSceneEffects(): () => void {
    this.suspensions++;this.options.engineering.setBusinessPicking(false);this.options.changed?.();
    const releases=[...this.renderers.values()].map(entry=>entry.adapter.suspend());let released=false;
    return()=>{if(released)return;released=true;for(const release of releases.reverse())release();this.suspensions=Math.max(0,this.suspensions-1);this.options.changed?.();};
  }
  dispose() { if(this.disposed)return;this.disposed=true;this.close();this.releaseRenderers();this.stopBinding();this.stopWatching();window.removeEventListener('focus',this.focus);this.panel.destroy(); }
}