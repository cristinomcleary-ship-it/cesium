import type { SceneDisplayItem } from './sceneDisplayPanel';
import { summarizeScenePresentation } from './scenePresentationData';
import { workbenchIcon } from './workbenchIcons';
import { ScenePresentationEffects } from './scenePresentationEffects';
import { PresentationScreenRecorder } from './presentationScreenRecorder';
import type { PresentationView } from './scenePresentationViews';
import { ScenePresentationFallDemo, type StartPresentationFallDemo } from './scenePresentationFallDemo';
import './scenePresentation.css';

export type ScenePresentationAction = 'workbench' | 'display' | 'home' | 'import' | 'data' | 'scene' | 'construction' | 'safety' | 'inspection' | 'presentation';
export type ScenePresentationItem = SceneDisplayItem & { startFallDemo?: StartPresentationFallDemo };
export type ScenePresentationSnapshot = {
  contextKey?: string;
  recordingContextPending?: boolean;
  projectName: string;
  items: readonly ScenePresentationItem[];
  overrides: Readonly<Record<string, boolean>>;
  ready: boolean;
  view?: PresentationView;
  error?: string;
};
type Options = {
  beforeOpen: () => boolean;
  onAction: (action: ScenePresentationAction) => void;
  onView: (view: PresentationView) => void;
  onBasemapChange: (value: string) => void;
  onOpenChange: (open: boolean) => void;
  onError: (message: string) => void;
};
const palette = ['#43d9ff', '#3c8cff', '#5ee3bd', '#c2a3ff', '#f0c766', '#89b8e8'];
const views: [PresentationView, Parameters<typeof workbenchIcon>[0], string, string][] = [
  ['pipelines', 'pipeline', '地下管线', '查看地下管线与结构模型'],
  ['machinery', 'machinery', '机械管理', '查看施工机械与倾斜摄影'],
  ['overview', 'sandtable', '项目总览', '查看倾斜摄影与结构模型'],
];
const shortcuts: [ScenePresentationAction, Parameters<typeof workbenchIcon>[0], string, string][] = [
  ['data', 'tiles', '数据资源', '图纸 · 模型'], ['scene', 'cube', '三维场景', '对象 · 标绘'],
  ['construction', 'construction', '临建规划', '设施 · 布置'], ['safety', 'safety', '安全管控', '机械 · 邻营'],
  ['inspection', 'video', '视频融合', '视频 AR'], ['presentation', 'report', '展示汇报', '沙盘 · 汇报'],
];
const safe = (value: string) => value.replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
const panel = (index: string, title: string, meta: string, content: string) => `<article class="sp-panel"><header class="sp-panel-heading"><span class="sp-panel-index">${index}</span><h2>${title}</h2><small>${meta}</small></header>${content}</article>`;
const number = (value: number) => value.toLocaleString('zh-CN');

/** Read-only presentation of the existing scene. Never owns a Viewer or changes persisted state. */
export class ScenePresentation {
  readonly root: HTMLElement;
  private snapshot: ScenePresentationSnapshot = {projectName:'当前工程', items:[], overrides:{}, ready:false};
  private openState = false;
  private disposed = false;
  private timer: number | undefined;
  private signature = '';
  private previousFocus: HTMLElement | null = null;
  private readonly clock: HTMLElement;
  private readonly objects: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly basemap: HTMLSelectElement;
  private readonly effects: ScenePresentationEffects;
  private readonly recording: PresentationScreenRecorder;
  private recordingContextKey: string | undefined;
  private recordingContextEstablished = false;
  private readonly recordHost: HTMLElement;
  private readonly recordSlot: HTMLElement;
  private readonly fallDemo: ScenePresentationFallDemo;
  private readonly listeners: (() => void)[] = [];

  constructor(private readonly container: HTMLElement, private readonly options: Options) {
    this.root = document.createElement('section');
    this.root.className = 'scene-presentation';
    this.root.hidden = true;
    this.root.setAttribute('aria-label', '工程数字孪生展示大屏');
    this.root.innerHTML = `
      <header class="sp-header">
        <div class="sp-header-side sp-header-left"><div class="sp-record"></div><span class="sp-brand">${workbenchIcon('cube')}<span>CESIUM<small>工程数字孪生</small></span></span><button type="button" data-sp-action="data">数据资源</button><button type="button" data-sp-action="safety">安全管控</button></div>
        <div class="sp-heading"><small>DIGITAL TWIN · SPATIAL OVERVIEW</small><h1>工程数字孪生展示平台</h1></div>
        <div class="sp-header-side sp-header-right"><time data-sp-clock></time><button type="button" data-sp-action="workbench">${workbenchIcon('settings')}返回工作台</button></div>
      </header>
      <main class="sp-layout">
        <aside class="sp-column sp-left" aria-label="工程资源概览">
          ${panel('01', '场景资源构成', 'RESOURCE', '<div class="sp-composition" data-sp-composition></div>')}
          ${panel('02', '工程要素', 'ELEMENTS', '<div class="sp-entity-grid" data-sp-entities></div>')}
          ${panel('03', '功能导航', 'WORKSPACE', `<nav class="sp-shortcuts" aria-label="展示页快捷功能">${shortcuts.map(([action, icon, title, subtitle]) => `<button type="button" data-sp-action="${action}">${workbenchIcon(icon)}<span>${title}<small>${subtitle}</small></span></button>`).join('')}</nav>`)}
        </aside>
        <section class="sp-center" aria-label="当前三维场景">
          <div class="sp-scene-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
          <div data-sp-camera-windows aria-label="监控画面"></div>
          <div class="sp-center-bottom">
            <div class="sp-map-settings">
              <div class="sp-scene-caption"><span>三维工程场景</span><strong>拖动旋转 · 滚轮缩放</strong><button type="button" class="sp-motion-toggle" data-sp-effects aria-pressed="true">粒子：开</button></div>
              <label class="sp-basemap">底图<select data-sp-basemap aria-label="展示页底图"></select></label>
            </div>
            <section class="sp-live-panel" data-sp-live-panel aria-label="现场摄像头" hidden>
              <label>摄像头<select data-sp-camera aria-label="现场摄像头"></select></label>
              <label data-sp-extra-label hidden>添加画面<select data-sp-camera-extra aria-label="添加监控画面"></select></label>
              <button type="button" data-sp-camera-retry hidden>重新连接</button>
              <button type="button" data-sp-camera-setup hidden>设置机位</button>
              <span role="status" data-sp-camera-status></span>
            </section>
            <div class="sp-views" role="group" aria-label="展示视角">${views.map(([view, icon, label, title]) => `<button type="button" data-sp-view="${view}" aria-pressed="false" title="${title}">${workbenchIcon(icon)}${label}</button>`).join('')}<button type="button" data-sp-live aria-expanded="false" aria-pressed="false" title="查看监控机位与直播投影">${workbenchIcon('video')}现场实况</button></div>
            <nav class="sp-scene-actions" aria-label="三维场景操作"><button type="button" data-sp-action="home">${workbenchIcon('home')}初始视角</button><button type="button" data-sp-action="display">${workbenchIcon('display')}对象目录</button><button type="button" data-sp-action="import">${workbenchIcon('tiles')}导入资料</button></nav>
          </div>
        </section>
        <aside class="sp-column sp-right" aria-label="场景状态与对象">
          ${panel('04', '场景显示状态', 'VISIBILITY', '<div class="sp-status-rings" data-sp-status></div><p class="sp-status-caption">以当前场景与个人显示设置为准</p>')}
          ${panel('05', '工程对象速览', 'OBJECTS', '<label class="sp-search"><span class="sp-sr-only">搜索工程对象</span><input type="search" placeholder="搜索对象名称或分类" autocomplete="off" /></label><div class="sp-object-list" data-sp-objects></div><p class="sp-panel-note" data-sp-results aria-live="polite"></p>')}
          ${panel('06', '分类显示概览', 'CATEGORIES', '<div class="sp-visibility-list" data-sp-visibility></div><p class="sp-panel-note">青色为已显示对象 · 数值为显示 / 总数</p>')}
        </aside>
      </main>
      <footer class="sp-footer"><span data-sp-state role="status">正在读取场景资料…</span><span data-sp-updated>正在读取场景</span></footer>`;
    container.append(this.root);
    this.fallDemo = new ScenePresentationFallDemo(this.node('.sp-right'), id => {
      const entry = [...this.root.querySelectorAll<HTMLButtonElement>('[data-sp-fall]')]
        .find(button => button.dataset.spFall === id && !button.disabled);
      (entry ?? this.search).focus({ preventScroll: true });
    });
    this.recordHost = this.node('.sp-record');
    this.recordSlot = this.recordHost.parentElement!;
    this.recording = new PresentationScreenRecorder(this.recordHost);
    this.listen(window, 'pagehide', () => this.recording.reset());
    this.listen(this.recordHost, 'keydown', event => {
      if (!this.openState && (event as KeyboardEvent).key === 'Escape' && this.recording.dismiss()) {
        event.preventDefault(); event.stopPropagation();
      }
    });
    this.clock = this.node('[data-sp-clock]');
    this.objects = this.node('[data-sp-objects]');
    this.search = this.node<HTMLInputElement>('.sp-search input');
    this.basemap = this.node<HTMLSelectElement>('[data-sp-basemap]');
    this.listen(this.basemap, 'change', () => this.options.onBasemapChange(this.basemap.value));
    const motionButton = this.node<HTMLButtonElement>('[data-sp-effects]');
    this.effects = new ScenePresentationEffects(this.root, state => {
      motionButton.textContent = state.reduced ? '静态粒子' : state.enabled ? '粒子：开' : '粒子：停';
      motionButton.setAttribute('aria-pressed', String(state.enabled && !state.reduced));
      motionButton.disabled = state.reduced;
      motionButton.title = state.reduced ? '已跟随系统减少动画设置' : '暂停或启用背景粒子';
    });
    this.listen(motionButton, 'click', () => this.effects.setEnabled(motionButton.getAttribute('aria-pressed') !== 'true'));
    this.listen(this.root, 'click', event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button');
      if (!button || button.disabled) return;
      if (button.dataset.spAction) {
        this.closeFallDemo();
        const action = button.dataset.spAction as ScenePresentationAction;
        if (action === 'workbench') this.close();
        else this.options.onAction(action);
      } else if (button.dataset.spView) {
        this.closeFallDemo();
        this.options.onView(button.dataset.spView as PresentationView);
      } else if (button.dataset.spCategory) {
        this.search.value = button.dataset.spCategory;
        this.renderObjects();
        this.search.focus({ preventScroll: true });
        this.search.closest('.sp-panel')?.scrollIntoView({ block: 'nearest' });
      } else if (button.dataset.spFall) {
        const item = this.snapshot.items.find(item => item.id === button.dataset.spFall);
        if (!item?.startFallDemo || item.visibilityAvailable === false || !(this.snapshot.overrides[item.id] ?? item.visible)) return;
        this.fallDemo.open(item.id, item.name, item.startFallDemo);
      } else if (button.dataset.spObject) {
        const item = this.snapshot.items.find(item => item.id === button.dataset.spObject);
        if (!item?.locate || item.visibilityAvailable === false || !(this.snapshot.overrides[item.id] ?? item.visible)) return;
        button.setAttribute('aria-busy', 'true');
        Promise.resolve().then(() => item.locate!()).catch(error => {
          const message = `定位失败：${error instanceof Error ? error.message : String(error)}`;
          this.node('[data-sp-state]').textContent = message;
          this.node('[data-sp-state]').classList.add('is-error');
          this.options.onError(message);
        })
          .finally(() => button.removeAttribute('aria-busy'));
      }
    });
    this.listen(this.search, 'input', () => this.renderObjects());
    this.listen(document, 'keydown', event => {
      if (this.openState && (event as KeyboardEvent).key === 'Escape') {
        event.preventDefault();
        if (this.fallDemo.close(true)) return;
        if (!this.recording.dismiss()) this.close();
      }
    });
    this.listen(document, 'visibilitychange', () => this.updateClockTimer());
  }

  private node<T extends HTMLElement = HTMLElement>(selector: string): T { return this.root.querySelector<T>(selector)!; }
  private listen(target: EventTarget, type: string, listener: EventListener): void {
    target.addEventListener(type, listener); this.listeners.push(() => target.removeEventListener(type, listener));
  }
  get isOpen(): boolean { return this.openState; }
  get hasActiveScreenCapture(): boolean { return this.recording.hasActiveCapture; }
  closeFallDemo(): void { this.fallDemo.close(); }

  setRecordingContext(key: string | undefined, pending = false): void {
    if (this.disposed || (!this.recordingContextEstablished && pending)) return;
    if (this.recordingContextEstablished && this.recordingContextKey !== key) this.recording.contextChanged();
    this.recordingContextKey = key;
    this.recordingContextEstablished = true;
  }

  open(): boolean {
    if (this.disposed) return false;
    if (this.openState) return true;
    if (!this.options.beforeOpen()) return false;
    this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openState = true;
    this.recordSlot.prepend(this.recordHost);
    this.recordHost.classList.remove('sp-record-workbench');
    this.recording.setActive(true);
    this.root.hidden = false;
    document.body.classList.add('scene-presentation-open');
    this.render();
    this.updateClockTimer();
    this.effects.setActive(true);
    this.options.onOpenChange(true);
    this.node<HTMLButtonElement>('[data-sp-action="workbench"]').focus({preventScroll:true});
    return true;
  }

  close(restoreFocus = true): void {
    if (!this.openState) return;
    this.closeFallDemo();
    this.openState = false;
    this.recording.setActive(false);
    this.recordHost.classList.add('sp-record-workbench');
    this.container.append(this.recordHost);
    this.root.hidden = true;
    document.body.classList.remove('scene-presentation-open');
    this.updateClockTimer();
    this.effects.setActive(false);
    this.options.onOpenChange(false);
    if (restoreFocus && this.previousFocus?.isConnected && this.previousFocus.getClientRects().length) this.previousFocus.focus({preventScroll:true});
  }

  setSnapshot(snapshot: ScenePresentationSnapshot): void {
    if (this.disposed) return;
    this.setRecordingContext(snapshot.contextKey, snapshot.recordingContextPending);
    if (this.snapshot.contextKey !== snapshot.contextKey) this.closeFallDemo();
    const selected = this.fallDemo.selectedItemId;
    if (selected) {
      const item = snapshot.items.find(item => item.id === selected);
      if (!item?.startFallDemo || item.visibilityAvailable === false || !(snapshot.overrides[selected] ?? item.visible)) this.closeFallDemo();
    }
    this.snapshot = {...snapshot, items:[...snapshot.items], overrides:{...snapshot.overrides}};
    const signature = JSON.stringify([snapshot.projectName, snapshot.ready, snapshot.error, snapshot.view, snapshot.items.map(item => [item.id, item.name, item.category, item.visible, item.visibilityAvailable, !!item.locate, !!item.startFallDemo, item.detail]), snapshot.overrides]);
    if (signature === this.signature) return;
    this.signature = signature;
    if (this.openState) this.render();
  }

  setBasemapOptions(selected: string, options: readonly {value: string; label: string}[]): void {
    if (this.disposed) return;
    const current = this.basemap.options;
    if (current.length !== options.length || options.some((item, i) => current[i].value !== item.value || current[i].text !== item.label)) {
      this.basemap.replaceChildren(...options.map(item => new Option(item.label, item.value)));
    }
    this.basemap.value = selected;
  }

  private updateClockTimer(): void {
    if (this.timer !== undefined) { window.clearInterval(this.timer); this.timer = undefined; }
    if (!this.openState || document.hidden || this.disposed) return;
    const tick = () => {
      const date = new Date();
      this.clock.textContent = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false}).format(date);
      this.clock.setAttribute('datetime', date.toISOString());
    };
    tick(); this.timer = window.setInterval(tick, 1000);
  }

  private render(): void {
    const {items, overrides, ready, error} = this.snapshot;
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-sp-view]')) {
      button.setAttribute('aria-pressed', String(this.snapshot.view === button.dataset.spView));
    }
    const summary = summarizeScenePresentation(items, overrides);
    const metric = (value: number) => ready ? number(value) : '—';
    this.root.setAttribute('aria-label', `工程数字孪生展示大屏 · ${this.snapshot.projectName || '当前工程'}`);
    this.node('[data-sp-state]').textContent = error || (ready ? 'CESIUM · 工程空间可视化' : '正在读取场景资料…');
    this.node('[data-sp-state]').title = error || '';
    this.node('[data-sp-state]').classList.toggle('is-error', !!error);
    const categories = summary.categories;
    const chartCategories = categories.length > 5
      ? [...categories.slice(0, 5), {name:'其他分类', total:categories.slice(5).reduce((total, category) => total + category.total, 0)}]
      : categories;
    let offset = 0;
    const stops = chartCategories.map((category, i) => {
      const start = offset; offset += category.total / Math.max(1, summary.total) * 100;
      return `${palette[i]} ${start}% ${offset}%`;
    });
    const ring = stops.length && ready ? `conic-gradient(${stops.join(',')})` : '#153650';
    this.node('[data-sp-composition]').innerHTML = `<div class="sp-donut" style="--sp-ring:${ring}" role="img" aria-label="场景对象共 ${metric(summary.total)} 项，分类明细见图例"><div class="sp-donut-hole"><strong>${metric(summary.total)}</strong><span>场景对象</span></div></div><div class="sp-legend">${ready && categories.length ? chartCategories.map((category, i) => `<div class="sp-legend-row"><i style="background:${palette[i]}"></i><span>${safe(category.name)}</span><b>${number(category.total)}</b></div>`).join('') : '<p class="sp-empty">' + (ready ? '暂无资源分类' : '正在读取分类…') + '</p>'}</div>`;
    this.node('[data-sp-entities]').innerHTML = [
      ['spatial', 'tiles', '空间数据', 'data'], ['safety', 'safety', '防护对象', 'safety'],
      ['markup', 'markup', '标绘对象', 'scene'], ['machinery', 'machinery', '机械设备', 'safety'],
    ].map(([key, icon, label, action]) => `<button type="button" class="sp-entity" data-sp-action="${action}">${workbenchIcon(icon as Parameters<typeof workbenchIcon>[0])}<strong>${metric(summary.counts[key as keyof typeof summary.counts])}</strong><span>${label}</span></button>`).join('')
      + `<button type="button" class="sp-entity sp-pipelines" data-sp-category="地下管线" title="查看已保存地下管线并定位">${workbenchIcon('pipeline')}<strong>${metric(summary.counts.pipelines)}</strong><span>地下管线</span></button>`;
    this.node('[data-sp-status]').innerHTML = [
      ['已显示', summary.visible, palette[0]], ['已隐藏', summary.hidden, palette[1]], ['未布置', summary.unplaced, palette[4]],
    ].map(([label, count, color]) => `<div class="sp-status-ring" style="--sp-ring:conic-gradient(${color} 0 ${ready ? Number(count) / Math.max(1, summary.total) * 100 : 0}%,#153650 0)"><span><strong>${metric(count as number)}</strong><small>${label}</small></span></div>`).join('');
    this.node('[data-sp-visibility]').innerHTML = ready && categories.length ? categories.map((category, i) => `<div class="sp-visibility-row"><div><span>${safe(category.name)}</span><b>${number(category.visible)}<small> / ${number(category.total)}</small></b></div><div class="sp-track"><i style="width:${category.visible / category.total * 100}%;background:${palette[i % palette.length]}"></i></div></div>`).join('') : `<p class="sp-empty">${ready ? '载入对象后显示分类统计' : '正在读取显示状态…'}</p>`;
    this.node('[data-sp-updated]').textContent = ready ? '数据来源：当前场景 · 仅统计可访问对象' : '正在读取当前场景';
    this.renderObjects();
  }

  private renderObjects(): void {
    const focused = this.objects.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    const focusedId = focused?.dataset.spObject ?? focused?.dataset.spFall;
    const focusedDemo = !!focused?.dataset.spFall;
    const query = this.search.value.trim().toLocaleLowerCase();
    const filtered = this.snapshot.items.filter(item => `${item.name} ${item.category}`.toLocaleLowerCase().includes(query));
    const shown = filtered.slice(0, 60);
    this.objects.innerHTML = this.snapshot.ready && shown.length ? shown.map(item => {
      const placed = item.visibilityAvailable !== false;
      const visible = placed && (this.snapshot.overrides[item.id] ?? item.visible);
      const canLocate = visible && !!item.locate;
      const unavailable = item.category === '地下管线' ? '显示未就绪' : '未布置';
      const unavailableTitle = item.category === '地下管线' ? item.detail || unavailable : '尚未布置';
      const locate = `<button class="sp-object" type="button" data-sp-object="${safe(item.id)}" ${canLocate ? '' : 'disabled'} title="${safe(item.name)} · ${canLocate ? '定位对象' : !placed ? safe(unavailableTitle) : !visible ? '对象已隐藏，请到对象目录调整显示' : '请到对象目录查看'}"><i class="${visible ? 'is-visible' : ''}"></i><span><strong>${safe(item.name)}</strong><small>${safe(item.category)} · ${!placed ? unavailable : visible ? '已显示' : '已隐藏'}</small></span><b>${canLocate ? '定位' : '—'}</b></button>`;
      return item.startFallDemo ? `<div class="sp-machine-row">${locate}<button class="sp-fall-entry" type="button" data-sp-fall="${safe(item.id)}" ${visible ? '' : 'disabled'} aria-label="${safe(item.name)}倾覆演示">倾覆演示</button></div>` : locate;
    }).join('') : `<p class="sp-empty">${!this.snapshot.ready ? '正在读取对象…' : query ? '没有匹配的对象' : '暂无工程对象<br>导入资料或在工作台布置对象后显示'}</p>`;
    this.node('[data-sp-results]').textContent = this.snapshot.ready ? `共 ${number(filtered.length)} 项${filtered.length > shown.length ? ' · 此处显示前 60 项，更多请搜索或打开对象目录' : ' · 可定位对象点击查看'}` : '等待场景载入';
    if (focusedId) {
      const next = [...this.objects.querySelectorAll<HTMLButtonElement>('button')].find(button => (focusedDemo ? button.dataset.spFall : button.dataset.spObject) === focusedId && !button.disabled);
      (next ?? this.search).focus({preventScroll:true});
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.close(false); this.disposed = true;
    this.recording.dispose();
    this.recordHost.remove();
    this.fallDemo.dispose();
    this.effects.dispose();
    for (const release of this.listeners.splice(0)) release();
    this.root.remove();
  }
}
