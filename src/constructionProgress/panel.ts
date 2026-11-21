import type { ProgressSnapshotJob } from './api';
import type { EngineeringCatalog } from '../engineeringComponents/catalog';
import { STATUS_LABELS, type ProgressTreeRow } from './state';
import type { ConstructionStatus, EngineeringProgressScope, ProgressCapabilities, ProgressCounts, ProgressEvent, ProgressSnapshotSummary } from './types';
import './panel.css';
export type ProgressAppearance = { pendingOpacity: number; flowSpeed: number; flowIntensity: number; flowWidth: number };
export type ProgressPanelActions = {
  close(): void; connect(): void; refresh(): void; register(scopeId?: string): void;
  mode(mode: 'current' | 'history'): void; effect(value: boolean): void; effectScope():void; appearance(value: ProgressAppearance): void;
  search(value: string): void; unit(value: string): void; target(value: string): void; type(value: string): void;
  expand(id: string): void; select(id: string, group: boolean): void; check(id: string, group: boolean, value: boolean): void;
  clearSelection(): void; apply(status: ConstructionStatus, reason: string): void;
  pick(value: boolean): void; locate(): void; hologram(): void;
  historyView(view: 'original' | 'corrected'): void; snapshot(id: string): void;
  retryJobs(reason:string):void;
  correct(status: ConstructionStatus, reason: string, date: string): void;
};
const ROW_HEIGHT = 38;
export class ConstructionProgressPanel {
  readonly root: HTMLElement;
  private rows: ProgressTreeRow[] = [];
  private viewport: HTMLElement;
  private content: HTMLElement;
  private busy = false;
  private canWrite = false;
  private capabilities?: ProgressCapabilities;
  private registered = false;
  private bound = false;
  private historyMode = false;
  private retryableJobs=false;
  private onScroll = () => this.renderRows();
  constructor(private actions: ProgressPanelActions) {
    this.root = document.createElement('section'); this.root.id = 'constructionProgressPanel';
    this.root.className = 'construction-progress-panel hidden'; this.root.setAttribute('aria-label', '施工进度展示');
    this.root.innerHTML = `<header><strong>施工进度展示</strong><button type="button" data-cp-action="close" aria-label="关闭施工进度">×</button></header>
      <nav aria-label="施工进度页面"><button type="button" data-cp-action="current" aria-pressed="true">当前进度</button><button type="button" data-cp-action="history" aria-pressed="false">历史三维回看</button></nav>
      <p data-cp="identity" class="cp-muted">请先接入已定位的工程模型。</p><p data-cp="message" role="status"></p>
      <div class="cp-row"><button type="button" data-cp-action="connect">接入工程模型</button><button type="button" data-cp-action="refresh">刷新状态</button><button type="button" data-cp-action="hologram">结构全息</button></div>
      <div data-cp="registration" class="cp-box"><strong>工程实体登记</strong><p>为当前模型建立独立进度；同一实体的全线和单元视图可关联已有登记。</p><label>工程实体<select data-cp="registration-scope"><option value="">新建独立工程实体</option></select></label><button type="button" data-cp-action="register">登记当前模型</button></div>
      <div data-cp="history-page" class="cp-box" hidden><label>记录视图<select data-cp="history-view"><option value="corrected">当前更正版</option><option value="original">当时原始记录</option></select></label><label>历史日期 / 修订<select data-cp="snapshot"><option value="">请选择已完成快照</option></select></label><p data-cp="snapshot-info" class="cp-muted">历史模式只读。日期快照覆盖该项目全部已登记工程实体。</p><details><summary>日终任务状态</summary><p data-cp="jobs-summary">正在读取日终任务。</p><ul data-cp="jobs"></ul><label>重试原因<input data-cp="retry-reason" type="text" maxlength="500" placeholder="失败处理后的重试说明"></label><button type="button" data-cp-action="retry-jobs">重新排队未完成任务</button></details></div>
      <div class="cp-row cp-effect"><label><input type="checkbox" data-cp="effect"> 显示施工状态效果</label><label><input type="checkbox" data-cp="pick"> 三维选择</label><button type="button" data-cp-action="locate">定位所选</button></div>
      <label>效果范围<select data-cp="effect-scope"><option value="all">全部已加载工程模型</option><option value="instance">当前接入模型</option><option value="unit">当前查看单元</option></select></label><p class="cp-muted">全线透明与流动效果需要额外绘制，可选择单元缩小效果范围；构件状态记录保持完整。</p><details><summary>施工效果参数</summary><div class="cp-appearance"><label>未施工透明度<input data-cp="pendingOpacity" type="range" min="0.05" max="0.95" step="0.05" value="0.35"></label><label>流动速度<input data-cp="flowSpeed" type="range" min="0" max="5" step="0.1" value="1"></label><label>光效强度<input data-cp="flowIntensity" type="range" min="0" max="1" step="0.05" value="0.55"></label><label>光带宽度<input data-cp="flowWidth" type="range" min="0.05" max="0.8" step="0.01" value="0.22"></label></div></details>
      <div class="cp-filters"><label>查看单元<select data-cp="unit"><option value="">全工程构件</option></select></label><input type="search" data-cp="search" placeholder="搜索编号、名称或类型" aria-label="搜索施工构件"></div>
      <div class="cp-summary" data-cp="counts"></div>
      <div class="cp-tree-head"><span>构件 / 分组</span><span>状态</span><span>已完成</span></div><div class="cp-tree" role="tree" aria-label="施工进度构件树" tabindex="0"><div class="cp-tree-content"></div></div>
      <p data-cp="selection" class="cp-muted">未选择构件</p>
      <div data-cp="current-page" class="cp-box"><div class="cp-row"><label>修改范围<select data-cp="target"><option value="selected">勾选构件</option><option value="group">当前分组</option><option value="unit">当前查看单元</option><option value="type">指定构件类型</option><option value="all">本工程实体全部构件</option></select></label><button type="button" data-cp-action="clear">清除勾选</button></div><label data-cp="type-label" hidden>构件类型<select data-cp="type"></select></label><p data-cp="target-summary" class="cp-muted"></p><label>操作说明<input type="text" data-cp="reason" maxlength="1000" placeholder="可填写现场说明"></label><div class="cp-status-actions"><button type="button" data-cp-action="set-pending">设为未施工</button><button type="button" data-cp-action="set-inProgress">设为正在施工</button><button type="button" data-cp-action="set-completed">设为已完成</button></div></div>
      <details data-cp="correction-panel"><summary>追加历史修正</summary><p class="cp-muted">独立补录操作，保留原始事件和快照。按上方所选范围修正指定日终状态。</p><label>修正日期<input type="date" data-cp="correction-date"></label><label>日终状态<select data-cp="correction-status"><option value="pending">未施工</option><option value="inProgress">正在施工</option><option value="completed">已完成</option></select></label><label>修正原因<textarea data-cp="correction-reason" maxlength="2000" rows="2" required></textarea></label><button type="button" data-cp-action="correct">提交追加修正</button></details>
      <details class="cp-events" open><summary>所选构件变更记录</summary><ol data-cp="events"></ol></details>
      <footer data-cp="footer">状态由项目服务保存；关闭展示不删除施工记录。</footer>`;
    document.body.append(this.root); this.viewport = this.root.querySelector('.cp-tree')!; this.content = this.root.querySelector('.cp-tree-content')!;
    this.viewport.addEventListener('scroll', this.onScroll); this.root.addEventListener('click', this.click); this.root.addEventListener('change', this.change);
    this.input('search').addEventListener('input', () => actions.search(this.input('search').value));
    for (const name of ['pendingOpacity', 'flowSpeed', 'flowIntensity', 'flowWidth']) this.input(name).addEventListener('input', () => actions.appearance(this.appearance));
    this.updateDisabled();
  }
  private element<T extends Element = HTMLElement>(name: string) { return this.root.querySelector<T>(`[data-cp="${name}"]`)!; }
  private input(name: string) { return this.element<HTMLInputElement>(name); }
  get isOpen() { return !this.root.classList.contains('hidden'); }
  get appearance(): ProgressAppearance { return { pendingOpacity: Number(this.input('pendingOpacity').value), flowSpeed: Number(this.input('flowSpeed').value), flowIntensity: Number(this.input('flowIntensity').value), flowWidth: Number(this.input('flowWidth').value) }; }
  get effectScope(): 'all'|'instance'|'unit' { return this.input('effect-scope').value as 'all'|'instance'|'unit'; }
  get target() { return this.input('target').value; }
  get typeId() { return this.input('type').value; }
  get unitId() { return this.input('unit').value; }
  open() { this.root.classList.remove('hidden'); this.renderRows(); }
  close() { this.root.classList.add('hidden'); this.input('pick').checked = false; }
  message(text: string, error = false) { const el = this.element('message'); el.textContent = text; el.classList.toggle('error', error); }
  setBusy(value: boolean) { this.busy = value; this.root.setAttribute('aria-busy', String(value)); this.updateDisabled(); }
  setMode(history: boolean) {
    this.historyMode = history; this.element('history-page').hidden = !history; this.element('current-page').hidden = history;
    for (const name of ['current', 'history']) this.root.querySelector(`[data-cp-action="${name}"]`)!.setAttribute('aria-pressed', String((name === 'history') === history));
    this.updateDisabled();
  }
  setContext(name: string, catalog?: EngineeringCatalog) {
    this.bound = !!catalog; this.element('identity').textContent = catalog ? `${name} · ${catalog.components.length.toLocaleString()} 个实体构件` : '请先接入已定位的工程模型。';
    const units = this.element<HTMLSelectElement>('unit'), types = this.element<HTMLSelectElement>('type');
    units.replaceChildren(new Option('全工程构件', ''), ...[...(catalog?.unitMembers.keys() ?? [])].map(id => new Option(id === 'A001' ? 'A001# 墩' : id === 'TN021' ? 'TN021 隧道' : id, id)));
    const typeNames = new Map(catalog?.components.map(item => [item.type, item.typeName]) ?? []);
    types.replaceChildren(...[...typeNames].map(([id, label]) => new Option(label, id)));
    this.input('search').value = ''; this.rows = []; this.renderRows(); this.updateDisabled();
  }
  setRegistration(registered: boolean, scopes: readonly EngineeringProgressScope[], capabilities?: ProgressCapabilities) {
    this.registered = registered; this.capabilities = capabilities; this.canWrite = !!capabilities?.write;
    this.element('registration').hidden = registered || !this.bound;
    const select = this.element<HTMLSelectElement>('registration-scope'), current = select.value;
    select.replaceChildren(new Option('新建独立工程实体', ''), ...scopes.map(scope => new Option(`${scope.scopeId} · ${scope.componentCount.toLocaleString()}件`, scope.scopeId)));
    if ([...select.options].some(item => item.value === current)) select.value = current;
    this.element('correction-panel').hidden = !registered || !capabilities?.correct; this.updateDisabled();
  }
  setRows(rows: ProgressTreeRow[], counts: ProgressCounts, selection: string, targetSummary: string) {
    this.rows = rows; this.element('counts').textContent = `未施工 ${counts.pending.toLocaleString()}　正在施工 ${counts.inProgress.toLocaleString()}　已完成 ${counts.completed.toLocaleString()} / ${counts.total.toLocaleString()}`;
    this.element('selection').textContent = selection; this.element('target-summary').textContent = targetSummary; this.renderRows();
  }
  setEffect(enabled: boolean) { this.input('effect').checked = enabled; }
  setPicking(enabled: boolean) { this.input('pick').checked = enabled; }
  setSnapshots(items: readonly ProgressSnapshotSummary[], selectedId: string | undefined, today: string) {
    const select = this.element<HTMLSelectElement>('snapshot');
    select.replaceChildren(new Option(items.length ? '请选择日期' : '暂无完整日快照', ''), ...items.map(item => new Option(`${item.businessDate} · 第${item.snapshotRevision}版 · ${item.mode === 'backfill' ? '停机补追' : item.mode === 'corrected' ? '追加修正' : '日终记录'}`, item.snapshotId)));
    select.value = selectedId ?? ''; this.input('correction-date').max = today;
  }
  setSnapshotInfo(text: string, businessDate?: string) { this.element('snapshot-info').textContent = text; if (businessDate) this.input('correction-date').value = businessDate; }
  setJobs(jobs:readonly ProgressSnapshotJob[]){
    const waiting=jobs.filter(job=>job.state!=='complete');this.retryableJobs=waiting.length>0;
    this.element('jobs-summary').textContent=jobs.length?'最近'+jobs.length+'项任务：已完成'+(jobs.length-waiting.length)+'项，待执行'+waiting.filter(job=>job.state==='pending').length+'项，失败'+waiting.filter(job=>job.state==='failed').length+'项。':'尚无已结束日期的日终任务。';
    const list=this.element('jobs');list.replaceChildren();for(const job of waiting){const item=document.createElement('li');item.textContent=job.businessDate+' · '+(job.view==='original'?'原始记录':'更正版')+' · '+(job.state==='failed'?'失败':'待执行')+' · 已尝试'+job.attempts+'次'+(job.error?' · '+job.error:'')+(job.state==='pending'?' · 下次'+job.nextAttemptAt:'');list.append(item);}this.updateDisabled();
  }
  setEvents(events: readonly ProgressEvent[]) {
    const list = this.element<HTMLOListElement>('events'); list.replaceChildren();
    if (!events.length) { const li = document.createElement('li'); li.textContent = '暂无所选范围内的变更记录。'; list.append(li); }
    for (const event of events) { const li = document.createElement('li'); li.textContent = `${event.effectiveDate} ${event.kind === 'correction' ? '补录修正' : '状态变更'}：${STATUS_LABELS[event.previousStatus]} → ${STATUS_LABELS[event.newStatus]}；${event.actorId}；记录时间 ${event.recordedAt}${event.reason ? '；' + event.reason : ''}`; list.append(li); }
  }
  setFooter(text: string) { this.element('footer').textContent = text; }
  private updateDisabled() {
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-cp-action^="set-"]')) button.disabled = this.busy || !this.registered || !this.canWrite || this.historyMode;
    this.root.querySelector<HTMLButtonElement>('[data-cp-action="register"]')!.disabled = this.busy || !this.bound || !this.capabilities?.register;
    this.root.querySelector<HTMLButtonElement>('[data-cp-action="retry-jobs"]')!.disabled=this.busy||!this.capabilities?.register||!this.retryableJobs;
    this.root.querySelector<HTMLButtonElement>('[data-cp-action="correct"]')!.disabled = this.busy || !this.registered || !this.capabilities?.correct;
    for(const name of ['snapshot','history-view','registration-scope','effect-scope'])this.input(name).disabled=this.busy;
    for(const name of ['current','history'])this.root.querySelector<HTMLButtonElement>('[data-cp-action="'+name+'"]')!.disabled=this.busy;
    for (const name of ['effect', 'pick']) this.input(name).disabled = !this.registered || this.busy;
    this.root.querySelector<HTMLButtonElement>('[data-cp-action="refresh"]')!.disabled = !this.bound || this.busy;
    this.root.querySelector<HTMLButtonElement>('[data-cp-action="hologram"]')!.disabled = !this.registered || this.busy;
  }
  private click = (event: MouseEvent) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-cp-action]'); if (!target || target.disabled) return;
    const action = target.dataset.cpAction!, row = target.closest<HTMLElement>('[data-cp-row]'), id = row?.dataset.cpRow;
    if (action === 'close') this.actions.close(); else if (action === 'connect') this.actions.connect();
    else if (action === 'refresh') this.actions.refresh(); else if (action === 'register') this.actions.register(this.input('registration-scope').value || undefined);
    else if (action === 'current' || action === 'history') this.actions.mode(action);
    else if (action === 'clear') this.actions.clearSelection(); else if (action === 'locate') this.actions.locate(); else if (action === 'hologram') this.actions.hologram();
    else if (action.startsWith('set-')) this.actions.apply(action.slice(4) as ConstructionStatus, this.input('reason').value.trim());
    else if (action === 'expand' && id) this.actions.expand(id);
    else if (action === 'select' && id) this.actions.select(id, row!.dataset.group === 'true');
    else if(action==='retry-jobs')this.actions.retryJobs(this.input('retry-reason').value.trim());
    else if (action === 'correct') this.actions.correct(this.input('correction-status').value as ConstructionStatus, this.input('correction-reason').value.trim(), this.input('correction-date').value);
  };
  private change = (event: Event) => {
    const target = event.target as HTMLInputElement, name = target.dataset.cp;
    if(name==='effect-scope')this.actions.effectScope();
    else if (name === 'effect') this.actions.effect(target.checked); else if (name === 'pick') this.actions.pick(target.checked);
    else if (name === 'unit') this.actions.unit(target.value); else if (name === 'type') this.actions.type(target.value);
    else if (name === 'target') { this.element('type-label').hidden = target.value !== 'type'; this.actions.target(target.value); }
    else if (name === 'history-view') this.actions.historyView(target.value as 'original' | 'corrected'); else if (name === 'snapshot') this.actions.snapshot(target.value);
    const row = target.closest<HTMLElement>('[data-cp-row]'); if (row && target.dataset.cpCheck !== undefined) this.actions.check(row.dataset.cpRow!, row.dataset.group === 'true', target.checked);
  };
  private renderRows() {
    this.content.style.height = `${this.rows.length * ROW_HEIGHT}px`;
    const start = Math.max(0, Math.floor(this.viewport.scrollTop / ROW_HEIGHT) - 3), end = Math.min(this.rows.length, start + Math.ceil((this.viewport.clientHeight || 300) / ROW_HEIGHT) + 6);
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const row = this.rows[index], el = document.createElement('div'); el.className = 'cp-tree-row' + (row.active ? ' active' : ''); el.style.top = `${index * ROW_HEIGHT}px`;
      el.dataset.cpRow = row.id; el.dataset.group = String(row.group); el.setAttribute('role', 'treeitem'); el.setAttribute('aria-level', String(row.depth + 1));
      if (row.group) el.setAttribute('aria-expanded', String(row.expanded));
      const label = document.createElement('div'); label.className = 'cp-tree-label'; label.style.paddingLeft = `${Math.min(8, row.depth) * 10}px`;
      const check = document.createElement('input'); check.type = 'checkbox'; check.dataset.cpCheck = ''; check.checked = row.selected === true; check.indeterminate = row.selected === 'mixed'; check.setAttribute('aria-label', `选择${row.name}`);
      const expand = document.createElement('button'); expand.type = 'button'; expand.dataset.cpAction = 'expand'; expand.textContent = row.group ? row.expanded ? '▾' : '▸' : '·'; expand.disabled = !row.group; expand.setAttribute('aria-label', `展开${row.name}`);
      const name = document.createElement('button'); name.type = 'button'; name.dataset.cpAction = 'select'; name.textContent = row.name; name.title = row.id;
      label.append(check, expand, name); const status = document.createElement('span'); status.className = 'cp-state'; status.textContent = row.summary; status.dataset.status = row.summary;
      const count = document.createElement('span'); count.className = 'cp-row-count'; count.textContent = `${row.counts.completed}/${row.counts.total}`;
      el.append(label, status, count); fragment.append(el);
    }
    this.content.replaceChildren(fragment);
  }
  destroy() { this.viewport.removeEventListener('scroll', this.onScroll); this.root.removeEventListener('click', this.click); this.root.removeEventListener('change', this.change); this.root.remove(); }
}