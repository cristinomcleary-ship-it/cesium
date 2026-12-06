import type { PlanningCadCoordinates, PlanningCadDrawing, PlanningCadFeature } from '../temporaryWorksCad';
import type { PipelineDraft, PipelinePlan, PipelineReference } from './types';
import { PIPELINE_LIMITS } from './types';
import { PipelineCadSelection, selectablePipelineFeatures } from './cadSelection';
import './panel.css';

export type PipelinePanelCallbacks = {
  onFile(file: File): void;
  onFeature(feature: PlanningCadFeature | undefined): void;
  onDraftChange(change: Partial<PipelineDraft>): void;
  onCoordinates(coordinates: PlanningCadCoordinates): void;
  onPickReference(modelId: string): void;
  onAlignReference(): void;
  onPreview(): void; onSave(): void; onCancel(): void; onCheck(): void;
  onEdit(id: string): void; onDelete(id: string): void; onLocate(id: string): void;
  onVisibility(id: string, visible: boolean): void;
  onLocateHit(index: number): void; onXray(enabled: boolean): void;
};
export type PipelinePanelState = {
  draft: PipelineDraft;
  targets: readonly { id: string; name: string }[];
  plans: readonly PipelinePlan[];
  visible?: Readonly<Record<string, boolean>>;
  busy: boolean; canEdit: boolean;
  status?: string; error?: boolean;
  reference?: PipelineReference;
  collision?: { text: string; hits: readonly { modelName: string; detail?: string }[] };
  canSave?: boolean; canCheck?: boolean; picking?: boolean; previewReady?: boolean;
  xray?: boolean; editingId?: string; cancelDisabled?: boolean;
};

export function pipelineElevationPreview(referenceHeight: number | undefined, coverDepth: number, diameterMm: number): { reference: number; crown: number; center: number } | undefined {
  if (referenceHeight === undefined || ![referenceHeight, coverDepth, diameterMm].every(Number.isFinite)
    || coverDepth < 0 || coverDepth > PIPELINE_LIMITS.maxCoverDepth
    || diameterMm < PIPELINE_LIMITS.minDiameterMm || diameterMm > PIPELINE_LIMITS.maxDiameterMm) return;
  return { reference: referenceHeight, crown: referenceHeight - coverDepth, center: referenceHeight - coverDepth - diameterMm / 2000 };
}

const numberText = (value: number | undefined, precision = 3) => value !== undefined && Number.isFinite(value) ? value.toFixed(precision) : '—';
const coordinateField = (key: string, title: string, extra = '') => `<label class="upp-field">${title}<input data-upp-coordinate="${key}" type="number" step="any" ${extra}></label>`;

/** Owns stable form nodes only. Geometry, draft authority and saving remain in the controller. */
export class PipelinePanel {
  private readonly events = new AbortController();
  private readonly selection: PipelineCadSelection;
  private features: PlanningCadFeature[] = [];
  private state?: PipelinePanelState;
  private selectedId = '';
  private coordinateKey = '';
  private targetKey = '';
  private planKey = '';
  private collisionKey = '';
  private disposed = false;

  constructor(private readonly root: HTMLElement, private readonly callbacks: PipelinePanelCallbacks) {
    root.classList.add('underground-pipeline-panel');
    root.innerHTML = `<div class="upp-intro"><span>UNDERGROUND PIPELINES</span><h2>地下管线</h2><p>选定图线，以摄影参考高程布置圆管。</p></div>
      <div class="upp-status" data-upp="status" role="status" aria-live="polite">导入图纸并选择一条原图线。</div>
      <fieldset class="upp-fields" data-upp="fields"><legend class="upp-sr-only">管线草稿参数</legend>
        <section class="upp-section"><h3><b>01</b> 图纸与选线</h3>
          <label class="upp-file">导入 CAD 图纸<input data-upp="file" type="file" accept=".dwg,.dxf,.cadimport"><small>DWG · 文本 DXF · CADIMPORT</small></label>
          <p class="upp-file-name" data-upp="file-name">尚未导入图纸</p>
          <label class="upp-field">图层筛选<select data-upp="layer"><option value="">全部图层</option></select></label>
          <div class="upp-cad-view"><canvas data-upp="canvas" role="img" aria-label="CAD 图纸预览。点击图线选择，拖动平移，滚轮缩放；也可使用下方图线列表选择。"></canvas>
            <div class="upp-cad-controls" aria-label="图纸视图"><button type="button" data-upp-action="zoom-in" aria-label="放大图纸">＋</button><button type="button" data-upp-action="zoom-out" aria-label="缩小图纸">−</button><button type="button" data-upp-action="fit">适应图纸</button></div></div>
          <p class="upp-hint">点击选线 · 拖动平移 · 滚轮缩放<br>青色为选中图线，金色圆点为起点。</p>
          <label class="upp-field">图线选择<select data-upp="feature"><option value="">请选择一条图线</option></select></label>
          <p class="upp-selection-info" data-upp="feature-info">未选择图线；不会自动拼接相邻线。</p>
          <p class="upp-hint" data-upp="drawing-note"></p>
        </section>
        <section class="upp-section"><h3><b>02</b> 管道参数</h3>
          <label class="upp-field">管线名称<input data-upp="name" maxlength="120" autocomplete="off" placeholder="例如：给水管线 01"></label>
          <div class="upp-grid"><label class="upp-field">常用外径（mm）<select data-upp="diameter-preset"><option value="">自定义</option>${[50,75,110,160,200,300,400,600,800,1000].map(value => `<option value="${value}">${value} mm</option>`).join('')}</select></label>
          <label class="upp-field">外径（mm）<input data-upp="diameter" type="number" min="1" max="10000" step="any" inputmode="decimal"></label></div>
          <label class="upp-field">管道颜色<span class="upp-color"><input data-upp="color" type="color" aria-label="选择管道颜色"><input data-upp="color-text" aria-label="管道颜色十六进制值" maxlength="7" spellcheck="false" placeholder="#35c8ef"></span></label>
        </section>
        <section class="upp-section"><h3><b>03</b> 摄影参考与埋深</h3>
          <label class="upp-field">参考摄影模型<select data-upp="target"><option value="">请选择已加载摄影</option></select></label>
          <button type="button" class="upp-pick" data-upp-action="pick">在摄影上拾取参考点</button>
          <p class="upp-reference" data-upp="reference">尚未拾取。点击实际摄影表面获取参考高程。</p>
          <label class="upp-field">管顶埋深（m）<input data-upp="cover" type="number" min="0" max="100" step="any" inputmode="decimal"></label>
          <p class="upp-hint">埋深从参考点至管顶。全线保持同一管顶高程，不自动跟随地形。</p>
          <dl class="upp-elevations"><div><dt>参考椭球高</dt><dd data-upp="height-reference">—</dd></div><div><dt>管顶椭球高</dt><dd data-upp="height-crown">—</dd></div><div><dt>中心椭球高</dt><dd data-upp="height-center">—</dd></div></dl>
        </section>
        <section class="upp-section"><h3><b>04</b> 图纸平面定位</h3>
          <label class="upp-field">坐标方式<select data-upp-coordinate="mode"><option value="local">局部工程坐标</option><option value="gaussKruger">高斯克吕格坐标</option><option value="geographic">经纬度坐标</option></select></label>
          <div class="upp-grid"><label class="upp-field" data-upp="unit-wrap">图纸长度单位<select data-upp-coordinate="unit"><option value="m">米（m）</option><option value="cm">厘米（cm）</option><option value="mm">毫米（mm）</option></select></label>
          <label class="upp-field">CAD 坐标顺序<select data-upp-coordinate="axisOrder"><option value="eastNorth">X 东 / Y 北</option><option value="northEast">X 北 / Y 东</option></select></label></div>
          <div data-upp="local-fields"><div class="upp-grid">${coordinateField('referenceX','控制点 CAD X')}${coordinateField('referenceY','控制点 CAD Y')}${coordinateField('longitude','对应经度（°）','min="-180" max="180"')}${coordinateField('latitude','对应纬度（°）','min="-90" max="90"')}</div>
          ${coordinateField('rotation','逆时针旋转角（°）','value="0"')}
          <button type="button" data-upp-action="align">选线起点对齐参考点</button><p class="upp-hint">此按钮将所选线起点绑定到已拾取参考点。请核对位置、单位、坐标顺序与旋转角。</p></div>
          <div data-upp="gauss-fields" hidden><div class="upp-grid">${coordinateField('centralMeridian','中央子午线（°）','min="-180" max="180"')}<label class="upp-field">分带<select data-upp-coordinate="bandWidth"><option value="3">3° 带</option><option value="6">6° 带</option></select></label></div>
          <label class="upp-check"><input type="checkbox" data-upp-coordinate="hasZonePrefix">东坐标含百万位带号</label>${coordinateField('zoneNumber','带号','min="1" max="60" step="1"')}
          <details><summary>模型平面偏移（可选）</summary><div class="upp-grid">${coordinateField('offsetEast','东向偏移（m）','value="0"')}${coordinateField('offsetNorth','北向偏移（m）','value="0"')}</div></details></div>
          <p class="upp-hint" data-upp="geographic-note" hidden>图纸 X/Y 按所选顺序解释为经纬度（度），长度单位不参与转换。</p>
        </section>
      </fieldset>
      <section class="upp-section upp-result"><h3><b>05</b> 生成与碰撞检查</h3>
        <div class="upp-actions"><button type="button" class="upp-primary" data-upp-action="preview">生成预览</button><button type="button" data-upp-action="save">保存管线</button><button type="button" data-upp-action="check">检查范围碰撞</button><button type="button" data-upp-action="cancel">取消操作 / 放弃草稿</button></div>
        <label class="upp-check upp-xray"><input type="checkbox" data-upp="xray">透视查看管线</label><p class="upp-hint">开启后可在工作台查看被地表或结构遮挡的管段。展示视角按实际前后关系显示。</p>
        <p class="upp-hint">按工程模型的包围范围快速检查，不计算三角面。范围内的空隙也可能提示疑似碰撞，请定位复核。</p>
        <p class="upp-collision" data-upp="collision" aria-live="polite">生成后可检查管体与模型范围是否重叠。</p><div class="upp-hits" data-upp="hits"></div>
      </section>
      <section class="upp-section upp-saved"><h3><b>06</b> 已保存管线 <small data-upp="count">0</small></h3><div data-upp="plans"><p class="upp-hint">当前项目尚无管线。</p></div></section>`;
    this.selection = new PipelineCadSelection(this.el<HTMLCanvasElement>('canvas'), feature => {
      if (!this.mutable()) return;
      this.selectedId = feature.id; this.input('feature').value = feature.id;
      this.selection.setSelected(feature); this.describeFeature(feature); this.callbacks.onFeature(feature);
    });
    root.addEventListener('click', event => this.click(event), { signal: this.events.signal });
    root.addEventListener('input', event => this.inputChanged(event), { signal: this.events.signal });
    root.addEventListener('change', event => this.changed(event), { signal: this.events.signal });
  }

  setDrawing(drawing: PlanningCadDrawing, fileName: string): void {
    if (this.disposed) return;
    this.features = selectablePipelineFeatures(drawing.features); this.selectedId = '';
    this.selection.setDrawing(this.features);
    this.el('file-name').textContent = fileName || '尚未导入图纸';
    const layers = [...new Set(this.features.map(feature => feature.layer))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    this.el<HTMLSelectElement>('layer').replaceChildren(new Option('全部图层', ''), ...layers.map(layer => new Option(layer || '未分层', layer)));
    this.updateFeatureOptions(); this.describeFeature();
    const omitted = drawing.features.length - this.features.length;
    this.el('drawing-note').textContent = [`${this.features.length} 条可选原图线${omitted ? `；已排除 ${omitted} 个合成链、面或无效图元` : ''}。`, ...drawing.warnings].join(' ');
  }

  render(state: PipelinePanelState): void {
    if (this.disposed) return;
    this.state = state;
    const { draft } = state, reference = state.reference ?? draft.reference;
    this.root.dataset.busy = String(state.busy);
    this.el<HTMLFieldSetElement>('fields').disabled = state.busy || !state.canEdit;
    this.selection.setEnabled(!state.busy && state.canEdit);
    this.setInput('name', draft.name); this.setInput('diameter', draft.diameterMm);
    this.setInput('cover', draft.coverDepth); this.setInput('color-text', draft.color);
    if (/^#[\da-f]{6}$/i.test(draft.color)) this.setInput('color', draft.color);
    const preset = this.el<HTMLSelectElement>('diameter-preset');
    if (document.activeElement !== preset) preset.value = [...preset.options].some(option => option.value === String(draft.diameterMm)) ? String(draft.diameterMm) : '';
    const feature = draft.source?.feature;
    if (feature?.id !== this.selectedId) {
      this.selectedId = feature?.id ?? '';
      this.updateFeatureOptions();
    }
    this.selection.setSelected(feature); this.describeFeature(feature);
    this.renderCoordinates(draft.coordinates);
    const targets = JSON.stringify(state.targets);
    if (targets !== this.targetKey) {
      this.targetKey = targets;
      const select = this.el<HTMLSelectElement>('target'), previous = select.value;
      select.replaceChildren(new Option('请选择已加载摄影', ''), ...state.targets.map(target => new Option(target.name, target.id)));
      select.value = state.targets.some(target => target.id === previous) ? previous : '';
    }
    if (reference && state.targets.some(target => target.id === reference.modelId)) this.setInput('target', reference.modelId);
    this.el('reference').textContent = reference
      ? `${reference.modelName} · 经度 ${numberText(reference.longitude, 7)}° / 纬度 ${numberText(reference.latitude, 7)}° · 参考椭球高 ${numberText(reference.height)} m`
      : '尚未拾取。点击实际摄影表面获取参考高程。';
    const heights = pipelineElevationPreview(reference?.height, draft.coverDepth, draft.diameterMm);
    for (const key of ['reference', 'crown', 'center'] as const) this.el(`height-${key}`).textContent = heights ? `${numberText(heights[key])} m` : '—';
    this.el('status').textContent = state.status || (state.canEdit ? '请选择图线，核对参数后生成预览。' : '当前账号仅可查看管线。');
    this.el('status').classList.toggle('is-error', !!state.error);
    this.action('pick').disabled = !this.mutable() || !this.input('target').value;
    this.action('pick').textContent = state.picking ? '正在拾取 · Esc 取消' : '在摄影上拾取参考点';
    this.action('align').disabled = !this.mutable() || !feature || !reference;
    this.action('preview').disabled = !this.mutable() || !feature || !reference;
    this.action('save').disabled = !this.mutable() || !state.canSave;
    this.action('check').disabled = state.busy || !state.canCheck;
    this.action('cancel').disabled = !!state.cancelDisabled || (!state.canEdit && !state.busy && !state.picking);
    this.el<HTMLInputElement>('xray').checked = !!state.xray;
    this.el('collision').textContent = state.collision?.text || '生成后可检查管体与模型范围是否重叠。';
    const collisionKey = JSON.stringify(state.collision?.hits ?? []);
    if (collisionKey !== this.collisionKey) {
      this.collisionKey = collisionKey;
      this.el('hits').replaceChildren(...(state.collision?.hits ?? []).map((hit, index) => {
        const button = document.createElement('button'); button.type = 'button'; button.dataset.uppHit = String(index);
        const name = document.createElement('strong'); name.textContent = hit.modelName;
        const detail = document.createElement('span'); detail.textContent = hit.detail || '定位碰撞位置'; button.append(name, detail); return button;
      }));
    }
    this.renderPlans(state);
  }

  dispose(): void { if (this.disposed) return; this.disposed = true; this.events.abort(); this.selection.dispose(); this.root.replaceChildren(); this.root.classList.remove('underground-pipeline-panel'); }

  private el<T extends HTMLElement = HTMLElement>(key: string): T { return this.root.querySelector<T>(`[data-upp="${key}"]`)!; }
  private input(key: string): HTMLInputElement | HTMLSelectElement { return this.el<HTMLInputElement | HTMLSelectElement>(key); }
  private action(key: string): HTMLButtonElement { return this.root.querySelector<HTMLButtonElement>(`[data-upp-action="${key}"]`)!; }
  private coord(key: string): HTMLInputElement | HTMLSelectElement { return this.root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-upp-coordinate="${key}"]`)!; }
  private mutable(): boolean { return !!this.state?.canEdit && !this.state.busy; }
  private setInput(key: string, value: string | number | undefined): void {
    const input = this.input(key), text = typeof value === 'number' ? Number.isFinite(value) ? String(value) : '' : value ?? '';
    if (document.activeElement !== input && input.value !== text) input.value = text;
  }
  private readNumber(input: HTMLInputElement | HTMLSelectElement): number { return input.value.trim() === '' ? NaN : Number(input.value); }
  private updateFeatureOptions(): void {
    const layer = this.input('layer').value, select = this.el<HTMLSelectElement>('feature');
    const features = this.features.filter(feature => !layer || feature.layer === layer);
    select.replaceChildren(new Option('请选择一条图线', ''), ...features.map(feature => new Option(`${feature.layer} · ${feature.sourceType} · ${feature.id}${feature.closed ? ' · 闭合' : ''}`, feature.id)));
    select.value = features.some(feature => feature.id === this.selectedId) ? this.selectedId : '';
  }
  private describeFeature(feature?: PlanningCadFeature): void {
    this.el('feature-info').textContent = feature ? `${feature.layer} · ${feature.sourceType} · ${feature.points.length} 个顶点 · ${feature.closed ? '闭合环线' : '原始图线'}。起点 X ${feature.points[0].x} / Y ${feature.points[0].y}` : '未选择图线；不会自动拼接相邻线。';
  }
  private coordinates(): PlanningCadCoordinates {
    const mode = this.coord('mode').value, axisOrder = this.coord('axisOrder').value as 'eastNorth' | 'northEast';
    const unit = this.coord('unit').value as 'm' | 'cm' | 'mm', n = (key: string) => this.readNumber(this.coord(key));
    if (mode === 'geographic') return { mode, axisOrder };
    if (mode === 'gaussKruger') {
      const hasZonePrefix = (this.coord('hasZonePrefix') as HTMLInputElement).checked;
      return { mode, unit, axisOrder, centralMeridian: n('centralMeridian'), bandWidth: Number(this.coord('bandWidth').value) as 3 | 6,
        hasZonePrefix, zoneNumber: hasZonePrefix ? n('zoneNumber') : 0, modelOffset: { east: n('offsetEast'), north: n('offsetNorth') } };
    }
    return { mode: 'local', unit, axisOrder, referenceX: n('referenceX'), referenceY: n('referenceY'), longitude: n('longitude'), latitude: n('latitude'), rotation: n('rotation') };
  }
  private coordinateVisibility(): void {
    const mode = this.coord('mode').value;
    this.el('local-fields').hidden = mode !== 'local'; this.el('gauss-fields').hidden = mode !== 'gaussKruger';
    this.el('geographic-note').hidden = mode !== 'geographic'; this.el('unit-wrap').hidden = mode === 'geographic';
    this.coord('zoneNumber').disabled = !(this.coord('hasZonePrefix') as HTMLInputElement).checked;
  }
  private renderCoordinates(coordinates?: PlanningCadCoordinates): void {
    const key = JSON.stringify(coordinates ?? null);
    if (this.coordinateKey === key) return;
    this.coordinateKey = key;
    const values: Record<string, unknown> = coordinates ? { ...coordinates } : { mode: 'local', unit: 'm', axisOrder: 'eastNorth', referenceX: '', referenceY: '', longitude: '', latitude: '', rotation: 0,
      centralMeridian: '', bandWidth: 3, hasZonePrefix: false, zoneNumber: '', offsetEast: 0, offsetNorth: 0 };
    if (coordinates?.mode === 'gaussKruger') { values.offsetEast = coordinates.modelOffset?.east ?? 0; values.offsetNorth = coordinates.modelOffset?.north ?? 0; values.bandWidth = coordinates.bandWidth ?? 3; }
    for (const [name, value] of Object.entries(values)) {
      const input = this.root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-upp-coordinate="${name}"]`); if (!input || input === document.activeElement) continue;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = !!value;
      else input.value = typeof value === 'number' ? Number.isFinite(value) ? String(value) : '' : String(value);
    }
    this.coordinateVisibility();
  }
  private inputChanged(event: Event): void {
    const target = event.target; if (!(target instanceof HTMLInputElement) || !this.mutable()) return;
    const key = target.dataset.upp;
    if (key === 'name') this.callbacks.onDraftChange({ name: target.value });
    else if (key === 'diameter') this.callbacks.onDraftChange({ diameterMm: this.readNumber(target) });
    else if (key === 'cover') this.callbacks.onDraftChange({ coverDepth: this.readNumber(target) });
    else if (key === 'color' || key === 'color-text') this.callbacks.onDraftChange({ color: target.value });
    else if (target.dataset.uppCoordinate && target.type !== 'checkbox') this.callbacks.onCoordinates(this.coordinates());
  }
  private changed(event: Event): void {
    const target = event.target; if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    if (target.dataset.upp === 'xray') { this.callbacks.onXray((target as HTMLInputElement).checked); return; }
    if (target.dataset.uppVisible) { this.callbacks.onVisibility(target.dataset.uppVisible, (target as HTMLInputElement).checked); return; }
    if (!this.mutable()) return;
    if (target.dataset.upp === 'file') { const file = (target as HTMLInputElement).files?.[0]; if (file) this.callbacks.onFile(file); target.value = ''; }
    else if (target.dataset.upp === 'layer') { this.selection.setLayer(target.value); this.updateFeatureOptions(); }
    else if (target.dataset.upp === 'feature') {
      const feature = this.features.find(item => item.id === target.value); this.selectedId = feature?.id ?? '';
      this.selection.setSelected(feature); this.describeFeature(feature); this.callbacks.onFeature(feature);
    } else if (target.dataset.upp === 'diameter-preset' && target.value) {
      this.input('diameter').value = target.value; this.callbacks.onDraftChange({ diameterMm: Number(target.value) });
    } else if (target.dataset.upp === 'target') {
      this.callbacks.onDraftChange({ reference: undefined }); this.action('pick').disabled = !target.value;
    } else if (target.dataset.uppCoordinate && (target instanceof HTMLSelectElement || target.type === 'checkbox')) {
      this.coordinateVisibility(); this.callbacks.onCoordinates(this.coordinates());
    }
  }
  private click(event: MouseEvent): void {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button || !this.root.contains(button) || button.disabled) return;
    if (button.dataset.uppHit !== undefined) { this.callbacks.onLocateHit(Number(button.dataset.uppHit)); return; }
    const id = button.dataset.uppId;
    switch (button.dataset.uppAction) {
      case 'zoom-in': this.selection.zoom(1.4); break;
      case 'zoom-out': this.selection.zoom(1 / 1.4); break;
      case 'fit': this.selection.fit(); break;
      case 'pick': this.callbacks.onPickReference(this.input('target').value); break;
      case 'align': this.callbacks.onAlignReference(); break;
      case 'preview': this.callbacks.onPreview(); break;
      case 'save': this.callbacks.onSave(); break;
      case 'check': this.callbacks.onCheck(); break;
      case 'cancel': this.callbacks.onCancel(); break;
      case 'edit': if (id) this.callbacks.onEdit(id); break;
      case 'delete': if (id) this.callbacks.onDelete(id); break;
      case 'locate': if (id) this.callbacks.onLocate(id); break;
    }
  }
  private renderPlans(state: PipelinePanelState): void {
    const key = JSON.stringify([state.plans.map(plan => [plan.id, plan.name, plan.diameterMm, plan.coverDepth, plan.color, plan.revision]), state.visible, state.canEdit, state.busy, state.editingId]);
    if (key === this.planKey) return; this.planKey = key;
    this.el('count').textContent = String(state.plans.length);
    const rows = state.plans.map(plan => {
      const article = document.createElement('article'); article.className = 'upp-plan'; article.dataset.editing = String(plan.id === state.editingId);
      const title = document.createElement('strong'); title.textContent = plan.name;
      const detail = document.createElement('p'); detail.textContent = `外径 ${plan.diameterMm} mm · 管顶埋深 ${plan.coverDepth} m`;
      const actions = document.createElement('div'); actions.className = 'upp-plan-actions';
      const label = document.createElement('label'); label.className = 'upp-check';
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = state.visible?.[plan.id] !== false; checkbox.dataset.uppVisible = plan.id;
      checkbox.setAttribute('aria-label', `显示 ${plan.name}`); label.append(checkbox, '显示'); actions.append(label);
      for (const [action, text] of [['locate', '定位'], ['edit', '编辑'], ['delete', '删除']]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = text; button.dataset.uppAction = action; button.dataset.uppId = plan.id;
        button.disabled = action !== 'locate' && (!state.canEdit || state.busy); actions.append(button);
      }
      article.append(title, detail, actions); return article;
    });
    if (rows.length) this.el('plans').replaceChildren(...rows);
    else { const empty = document.createElement('p'); empty.className = 'upp-hint'; empty.textContent = '当前项目尚无管线。'; this.el('plans').replaceChildren(empty); }
  }
}
