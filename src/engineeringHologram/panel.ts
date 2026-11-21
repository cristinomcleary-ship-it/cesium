import type { DimensionAnnotation, DimensionAnnotationValue, HologramDisplayValue, HologramResource } from '../constructionProgress/types';
import { convertDimension, type AutomaticDimension } from './measurements';
import type { AvailableHologramUnit } from './resources';
import type { ClassificationItem } from './classification';
import './panel.css';

export type HologramPanelState = {
  busy: boolean; message: string; canEdit: boolean; canBind: boolean; canConfirmDesign: boolean; units: AvailableHologramUnit[]; unitId?: string;
  resource?: HologramResource; config: HologramDisplayValue; configReason: string; progressMessage?: string;
  components: { id: string; name: string }[]; componentId?: string; measurementKey?: string;
  measurements: { key: string; name: string }[]; automatic?: AutomaticDimension; classification?: ClassificationItem[];
  annotation?: DimensionAnnotation; annotationValue?: DimensionAnnotationValue; annotationReason: string;
};
type Actions = {
  close(): void; unit(id: string): void; bind(): void; reload(): void; preview(): void;
  config(value: HologramDisplayValue): void; configReason(value: string): void; saveConfig(): void; restore(): void;
  component(id: string): void; measurement(key: string): void; annotation(value: DimensionAnnotationValue): void;
  annotationReason(value: string): void; saveAnnotation(): void; automatic(): void; custom(): void; removeAnnotation(): void;
};
const escape = (text: unknown): string => String(text ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));
const checked = (value: unknown) => value ? ' checked' : '';
const selected = (a: unknown, b: unknown) => a === b ? ' selected' : '';
const numeric = (id: string, label: string, value: number, extra = '') => `<label>${label}<input id="${id}" type="number" step="any" value="${escape(value)}" ${extra}></label>`;
const triple = (id: string, label: string, value: number[]) => `<label>${label}<input id="${id}" value="${escape(value.join(', '))}" placeholder="X, Y, Z" inputmode="decimal"></label>`;
export class EngineeringHologramPanel {
  readonly element = document.createElement('section');
  private state?: HologramPanelState;
  constructor(private actions: Actions) {
    this.element.className = 'eh-panel'; this.element.dataset.hologramPanel = ''; this.element.hidden = true;
    this.element.setAttribute('aria-label', '工程全息与尺寸'); document.body.append(this.element);
    this.element.addEventListener('click', event => {
      const action = (event.target as HTMLElement).closest<HTMLElement>('[data-eh-action]')?.dataset.ehAction;
      if (action && action in this.actions) (this.actions[action as keyof Actions] as () => void)();
    });
    this.element.addEventListener('change', event => this.change(event.target as HTMLInputElement));
    this.element.addEventListener('input', event => {
      const target = event.target as HTMLInputElement;
      if (target.id === 'eh-config-reason') this.actions.configReason(target.value);
      if (target.id === 'eh-reason') this.actions.annotationReason(target.value);
    });
  }
  get open(): boolean { return !this.element.hidden; }
  show(): void { this.element.hidden = false; }
  hide(): void { this.element.querySelector('[data-eh-preview]')?.remove(); this.element.hidden = true; }
  private value(id: string): string { return this.element.querySelector<HTMLInputElement>(`#${id}`)?.value ?? ''; }
  private boolean(id: string): boolean { return this.element.querySelector<HTMLInputElement>(`#${id}`)?.checked ?? false; }
  private vector(id: string): [number, number, number] {
    const values = this.value(id).split(/[,，\s]+/).filter(Boolean).map(Number);
    if (values.length !== 3 || values.some(value => !Number.isFinite(value))) throw new Error('坐标、方向和旋转必须输入三个有限数值。');
    return values as [number, number, number];
  }
  private change(target: HTMLInputElement): void {
    const state = this.state; if (!state) return;
    try {
      if (target.id === 'eh-unit') { this.actions.unit(target.value); return; }
      if (target.id === 'eh-component') { this.actions.component(target.value); return; }
      if (target.id === 'eh-measurement') { this.actions.measurement(target.value); return; }
      if (target.closest('[data-eh-config]')) {
        const hidden = new Set(state.config.hiddenComponentIds ?? []);
        if (state.componentId) { if (this.boolean('eh-component-hidden')) hidden.add(state.componentId); else hidden.delete(state.componentId); }
        const config: HologramDisplayValue = { mode: this.value('eh-mode') as HologramDisplayValue['mode'], opacity: Number(this.value('eh-opacity')),
          wireframe: this.boolean('eh-wireframe'), visible: this.boolean('eh-visible'), direction: this.vector('eh-direction'), distance: Number(this.value('eh-distance')),
          level: this.value('eh-level') as HologramDisplayValue['level'], step: Number(this.value('eh-step')), componentId: state.componentId,
          rotation: this.vector('eh-rotation'), scale: Number(this.value('eh-scale')), hiddenComponentIds: [...hidden] };
        this.actions.config(config); state.config = config;
      }
      if (target.closest('[data-eh-annotation]') && state.annotationValue) {
        if (target.id === 'eh-dimension-unit' && state.annotationValue.displayValue !== null) {
          this.element.querySelector<HTMLInputElement>('#eh-display-value')!.value = String(convertDimension(state.annotationValue.displayValue, state.annotationValue.unit, target.value as DimensionAnnotationValue['unit']));
        }
        if (target.id === 'eh-design-unit' && state.annotationValue.design) {
          this.element.querySelector<HTMLInputElement>('#eh-design-value')!.value = String(convertDimension(state.annotationValue.design.value, state.annotationValue.design.unit, target.value as DimensionAnnotationValue['unit']));
        }
        const raw = this.value('eh-display-value'), design = this.value('eh-design-value');
        const value: DimensionAnnotationValue = { ...state.annotationValue, displayValue: raw.trim() === '' ? null : Number(raw), text: this.value('eh-text'),
          unit: this.value('eh-dimension-unit') as DimensionAnnotationValue['unit'], prefix: this.value('eh-prefix'), suffix: this.value('eh-suffix'),
          anchor: this.vector('eh-anchor'), offset: this.vector('eh-offset'), leaderEnd: this.vector('eh-leader-end'),
          leader: this.boolean('eh-leader'), visible: this.boolean('eh-dimension-visible'),
          design: design.trim() === '' ? undefined : { value: Number(design), unit: this.value('eh-design-unit') as DimensionAnnotationValue['unit'], source: this.value('eh-design-source'), verified: this.boolean('eh-design-verified') } };
        this.actions.annotation(value); state.annotationValue = value;
      }
      this.element.querySelector<HTMLElement>('[data-eh-input-error]')!.textContent = '';
    } catch (error) { this.element.querySelector<HTMLElement>('[data-eh-input-error]')!.textContent = error instanceof Error ? error.message : String(error); }
  }
  render(state: HologramPanelState): void {
    this.state = state;
    const config = state.config, value = state.annotationValue, busy = state.busy ? ' disabled' : '', write = state.canEdit && !state.busy ? '' : ' disabled';
    this.element.innerHTML = `<header><strong>工程全息与尺寸</strong><button data-eh-action="close" aria-label="关闭全息">×</button></header>
      <div class="eh-body"><p role="status" class="eh-status">${escape(state.message)}</p><p role="alert" data-eh-input-error></p>
      <label>已核验结构单元<select id="eh-unit"${busy}><option value="">选择结构单元</option>${state.units.map(unit => `<option value="${escape(unit.unitId)}"${selected(unit.unitId, state.unitId)}>${escape(unit.unitId)} · ${unit.count} 件</option>`).join('')}</select></label>
      <div class="eh-actions"><button id="eh-bind" data-eh-action="bind"${!state.canBind || state.busy || !state.unitId ? ' disabled' : ''}>关联当前单元</button><button data-eh-action="reload"${busy}>重新加载</button><button id="eh-preview" data-eh-action="preview"${busy}>网页预览</button></div>
      <small>${state.resource ? `关联版本 ${state.resource.revision} · ${escape(state.resource.sourceModelRevision)} · SHA ${escape(state.resource.modelSha256.slice(0, 12))}` : '尚未关联该单元；关联会记录操作人与原因。'}</small>
      <label>构件<select id="eh-component"${busy}>${state.components.map(item => `<option value="${escape(item.id)}"${selected(item.id, state.componentId)}>${escape(item.name)} · ${escape(item.id)}</option>`).join('')}</select></label>
      <p data-eh-progress>${escape(state.progressMessage ?? '施工三态跟随“施工进度”的统一显示开关；未开启时使用常规全息样式。')}</p>
      <fieldset data-eh-config${state.resource && !state.busy ? '' : ' disabled'}><legend>独立副本展示</legend>
      <div class="eh-grid"><label>模式<select id="eh-mode"><option value="overlay"${selected(config.mode, 'overlay')}>原位叠加</option><option value="exploded"${selected(config.mode, 'exploded')}>偏移展开</option></select></label>
      <label>展开范围<select id="eh-level"><option value="whole"${selected(config.level, 'whole')}>整体 / 高程逐级</option><option value="component"${selected(config.level, 'component')}>当前构件</option></select></label>
      ${numeric('eh-opacity', '整体透明度', config.opacity, 'min="0" max="1" step="0.05"')}${numeric('eh-distance', '每级距离（m）', config.distance, 'min="0" max="10000"')}
      ${numeric('eh-step', '展开级数（0恢复）', config.step ?? 1, 'min="0" max="10000" step="1"')}${numeric('eh-scale', '副本展示比例', config.scale ?? 1, 'min="0.01" max="100"')}
      ${triple('eh-direction', '源工程 XYZ 展开方向', config.direction)}${triple('eh-rotation', '副本 Z/Y/X 旋转（°）', config.rotation ?? [0, 0, 0])}</div>
      <div class="eh-checks"><label><input id="eh-wireframe" type="checkbox"${checked(config.wireframe)}>线框</label><label><input id="eh-visible" type="checkbox"${checked(config.visible)}>显示副本</label><label><input id="eh-component-hidden" type="checkbox"${checked(config.hiddenComponentIds?.includes(state.componentId ?? ''))}>隐藏当前件</label></div>
      <small>整体展开按源模型中心高程分层，仅为展示顺序。0 级恢复位置；原模型始终保持原位。施工三态跟随统一显示开关，完成态保留原材质；整体透明度始终生效，未施工透明度另叠加施工进度设置。</small></fieldset>
      <label>展示配置变更原因<input id="eh-config-reason" maxlength="2000" value="${escape(state.configReason)}"></label>
      <div class="eh-actions"><button id="eh-save-config" data-eh-action="saveConfig"${write}>保存展示配置</button><button id="eh-restore" data-eh-action="restore"${busy}>恢复原位与比例</button></div>
      <section data-eh-classification aria-label="分类自动量测"><h3>分类自动量测与资源统计</h3>${state.classification?.map(item => `<div class="eh-classification-item" data-eh-classification-key="${escape(item.key)}" data-eh-measured="${item.value !== undefined}" data-eh-value="${item.value ?? ''}"><strong>${escape(item.label)}：${item.value === undefined ? '不可判定' : `${Number(item.value.toFixed(6))} ${escape(item.unit)}`}</strong><small>${escape(item.reason)}${item.editable ? ' 可在下方量测项中编辑展示值、设计来源或恢复自动。' : ' 只读自动结果。'}</small></div>`).join('') ?? '<p>加载已核验结构后显示。</p>'}</section>
      <fieldset${state.components.length && !state.busy ? '' : ' disabled'}><legend>尺寸与标注</legend>
      <label>量测项<select id="eh-measurement">${state.measurements.map(item => `<option value="${escape(item.key)}"${selected(item.key, state.measurementKey)}>${escape(item.name)}</option>`).join('')}</select></label>
      <p id="eh-auto-value">${state.automatic ? `${escape(state.automatic.label)}：${Number(state.automatic.value.toFixed(6))} m（实际顶点；${state.automatic.method === 'source-axis-aabb' ? '源工程轴向 AABB' : state.automatic.method === 'source-z-span' ? '源 Z 竖向跨度' : state.automatic.method === 'source-validated-circle' ? '经校验圆截面' : state.automatic.method === 'source-oriented-rectangle' ? '真实矩形边方向' : '同类型几何中心水平间距'}）` : '自定义标注无自动几何值。'}</p>
      <small>XYZ 轴向包围尺寸不是斜构件轴长或桩径；分类尺寸仅在几何校验通过后提供。单位为源模型米制，不受副本展示比例影响，均不自动等同设计尺寸。</small>
      <p id="eh-annotation-status" data-deleted="${!!value?.deleted}">${value?.deleted ? '已删除，当前不显示。点击“恢复自动并保存”可恢复标注；自动量测、设计值和审计记录均保留。' : state.annotation ? '已保存标注，可编辑或删除；历史记录保留。' : '尚未保存标注。'}</p>
      ${value ? `<div data-eh-annotation class="eh-grid"><label>人工展示值（留空为自动）<input id="eh-display-value" type="number" step="any" value="${value.displayValue ?? ''}"></label>
      <label>展示单位<select id="eh-dimension-unit">${['m', 'cm', 'mm'].map(unit => `<option${selected(unit, value.unit)}>${unit}</option>`).join('')}</select></label>
      <label class="eh-span">标注文字<input id="eh-text" maxlength="500" value="${escape(value.text)}"></label><label>前缀<input id="eh-prefix" maxlength="100" value="${escape(value.prefix)}"></label><label>后缀<input id="eh-suffix" maxlength="100" value="${escape(value.suffix)}"></label>
      ${triple('eh-anchor', '标注基点 XYZ（m）', value.anchor)}${triple('eh-offset', '文字偏移 XYZ（m）', value.offset)}${triple('eh-leader-end', '引线箭头端 XYZ（m）', value.leaderEnd ?? value.anchor)}
      <label><input id="eh-leader" type="checkbox"${checked(value.leader)}>显示引线箭头</label><label><input id="eh-dimension-visible" type="checkbox"${checked(value.visible)}${value.deleted ? ' disabled' : ''}>显示标注</label>
      <label>独立设计值（可留空）<input id="eh-design-value" type="number" min="0" step="any" value="${value.design?.value ?? ''}"></label><label>设计单位<select id="eh-design-unit">${['m', 'cm', 'mm'].map(unit => `<option${selected(unit, value.design?.unit ?? 'm')}>${unit}</option>`).join('')}</select></label>
      <label class="eh-span">设计资料来源<input id="eh-design-source" maxlength="2000" value="${escape(value.design?.source)}"></label><label class="eh-span"><input id="eh-design-verified" type="checkbox"${checked(value.design?.verified)}${state.canConfirmDesign ? '' : ' disabled'}>已核对来源并确认设计值（需确认权限）</label></div>
      <p class="eh-history">${value.design?.verified ? `已确认设计值：${escape(value.design.value)} ${escape(value.design.unit)}；来源：${escape(value.design.source)}` : '设计值：未确认'}<br>${state.annotation ? `上次保存：${escape(state.annotation.updatedAt)} · ${escape(state.annotation.updatedBy)} · 修订 ${state.annotation.revision} · 上次展示值 ${state.annotation.value.displayValue === null ? '自动' : escape(state.annotation.value.displayValue) + ' ' + escape(state.annotation.value.unit)}` : '尚未保存人工标注'}</p>` : ''}
      <label>标注变更原因<input id="eh-reason" maxlength="2000" value="${escape(state.annotationReason)}"></label>
      <div class="eh-actions"><button id="eh-save-dimension" data-eh-action="saveAnnotation"${value?.deleted ? ' disabled' : write}>保存标注</button><button id="eh-auto" data-eh-action="automatic"${!state.automatic || !state.canEdit || state.busy ? ' disabled' : ''}>恢复自动并保存</button><button id="eh-custom" data-eh-action="custom"${write}>新增自定义</button><button id="eh-delete" data-eh-action="removeAnnotation"${(!state.annotation && !state.measurementKey?.startsWith('custom:')) || !value || value.deleted || !state.canEdit || state.busy ? ' disabled' : ''}>删除标注</button></div>
      <small>修改只影响展示；保存保留自动量测、旧新值、操作人、时间和原因。配置与标注冲突须重新加载。</small></fieldset></div>`;
  }
  previewDocument(documentText: string): void {
    this.element.querySelector('[data-eh-preview]')?.remove();
    const container = document.createElement('div'); container.dataset.ehPreview = ''; container.className = 'eh-preview';
    const close = document.createElement('button'); close.textContent = '关闭网页预览'; close.addEventListener('click', () => container.remove());
    const frame = document.createElement('iframe'); frame.title = '已核验结构网页预览'; frame.sandbox.add('allow-scripts'); frame.referrerPolicy = 'no-referrer';
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">${documentText}`;
    container.append(close, frame); this.element.append(container);
  }
  dispose(): void { this.element.remove(); }
}
