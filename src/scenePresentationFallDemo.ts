import type { RailSafetyFallDemoSnapshot } from './railSafetyFallDemo';
import type { PresentationFallDemoSession } from './railSafetyPanel';

export type StartPresentationFallDemo = (onChange: (state: RailSafetyFallDemoSnapshot) => void) => PresentationFallDemoSession | undefined;

/** Presentation controls for the existing disposable scene copy; never edits the machine. */
export class ScenePresentationFallDemo {
  readonly root = document.createElement('section');
  private session?: PresentationFallDemoSession;
  private state?: RailSafetyFallDemoSnapshot;
  private generation = 0;
  private itemId?: string;
  private readonly events = new AbortController();

  constructor(private readonly host: HTMLElement, private readonly restoreFocus: (itemId: string) => void) {
    this.root.className = 'sp-fall-demo';
    this.root.hidden = true;
    this.root.setAttribute('aria-label', '机械倾覆演示');
    this.root.innerHTML = `<header><div><small>倾覆演示</small><h2 data-sp-fall-name></h2></div><button type="button" data-sp-fall-action="close" aria-label="退出倾覆演示">退出</button></header>
      <p class="sp-fall-status" role="status" data-sp-fall-status></p>
      <label class="sp-fall-angle">倾覆角度 <output data-sp-fall-angle>0°</output><input type="range" min="0" max="90" step="1" value="0" data-sp-fall-input="angle" aria-label="倾覆角度" /></label>
      <label class="sp-fall-direction">倾覆方位 <span><input type="number" min="0" max="360" step="0.1" value="0" data-sp-fall-input="direction" aria-label="倾覆方位" /> °</span></label>
      <div class="sp-fall-actions"><button type="button" data-sp-fall-action="play">播放</button><button type="button" data-sp-fall-action="reset">复位</button><button type="button" data-sp-fall-action="locate">定位机械</button></div>
      <p class="sp-fall-note">吊机默认朝吊臂地面投影方向倾覆，支承线与投影成 90°。仅作运动演示，不修改机械布置。</p>`;
    host.append(this.root);
    this.root.addEventListener('click', event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('[data-sp-fall-action]');
      if (!button || button.disabled) return;
      if (button.dataset.spFallAction === 'close') this.close(true);
      else if (button.dataset.spFallAction === 'locate') this.session?.frame();
      else if (button.dataset.spFallAction === 'reset') this.session?.reset();
      else if (button.dataset.spFallAction === 'play') this.session?.set({ playing: !this.state?.playing });
    }, { signal: this.events.signal });
    const change = (event: Event) => {
      const input = event.target as HTMLInputElement;
      if (!input.matches('[data-sp-fall-input]') || input.disabled || !input.value.trim() || !input.validity.valid) return;
      const value = input.valueAsNumber;
      if (Number.isFinite(value)) this.session?.set({ [input.dataset.spFallInput!]: value, playing: false });
    };
    this.root.addEventListener('input', event => {
      if ((event.target as HTMLInputElement).dataset.spFallInput === 'angle') change(event);
    }, { signal: this.events.signal });
    this.root.addEventListener('change', change, { signal: this.events.signal });
    this.root.addEventListener('focusout', event => {
      const input = event.target as HTMLInputElement;
      if (input.dataset.spFallInput !== 'direction' || !this.state || input.disabled) return;
      const invalid = !input.value.trim() || !input.validity.valid;
      input.value = String(Math.round(this.state.direction * 10) / 10);
      if (invalid) this.setStatus('请输入 0–360° 的方位，已恢复当前演示值。', true);
    }, { signal: this.events.signal });
  }

  get selectedItemId(): string | undefined { return this.itemId; }

  open(itemId: string, name: string, start: StartPresentationFallDemo): void {
    this.close();
    const generation = ++this.generation;
    this.itemId = itemId;
    this.root.querySelector('[data-sp-fall-name]')!.textContent = name;
    this.root.hidden = false;
    this.host.classList.add('has-fall-demo');
    this.setStatus('正在准备机械演示…');
    this.root.querySelector('[data-sp-fall-angle]')!.textContent = '—';
    this.root.querySelector<HTMLInputElement>('[data-sp-fall-input="angle"]')!.value = '0';
    this.root.querySelector<HTMLInputElement>('[data-sp-fall-input="direction"]')!.value = '';
    this.root.querySelector<HTMLButtonElement>('[data-sp-fall-action="play"]')!.textContent = '播放';
    this.enable(false);
    try {
      const session = start(state => {
        if (generation !== this.generation) return;
        this.state = state;
        if (!state.active && !state.error) { this.close(); return; }
        this.render(state);
      });
      if (generation !== this.generation) { session?.stop(); return; }
      this.session = session;
      if (!session) this.setStatus('当前机械不可演示，请确认机械已显示且拥有模型查看权限。', true);
    } catch (error) {
      this.setStatus(error instanceof Error ? error.message : '演示加载失败，请重新开启。', true);
    }
    this.root.querySelector<HTMLButtonElement>('[data-sp-fall-action="close"]')!.focus({ preventScroll: true });
  }

  close(restoreFocus = false): boolean {
    if (!this.itemId) return false;
    ++this.generation;
    const session = this.session, itemId = this.itemId;
    this.session = undefined; this.state = undefined; this.itemId = undefined;
    this.root.hidden = true;
    this.host.classList.remove('has-fall-demo');
    session?.stop();
    if (restoreFocus) this.restoreFocus(itemId);
    return true;
  }

  private setStatus(message: string, error = false): void {
    const status = this.root.querySelector<HTMLElement>('[data-sp-fall-status]')!;
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle('is-error', error);
  }
  private enable(enabled: boolean): void {
    for (const input of this.root.querySelectorAll<HTMLInputElement>('input')) input.disabled = !enabled;
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('button:not([data-sp-fall-action="close"])')) button.disabled = !enabled;
  }
  private render(state: RailSafetyFallDemoSnapshot): void {
    this.enable(state.active && !state.loading && !state.error);
    this.setStatus(state.error || state.projectionError || (state.loading ? '正在加载机械演示…' : state.playing ? '正在演示' : state.angle >= 90 ? '演示完成 · 可复位后重播' : '已暂停 · 可拖动角度'), !!state.error || !!state.projectionError);
    this.root.querySelector('[data-sp-fall-angle]')!.textContent = `${state.angle.toFixed(0)}°`;
    this.root.querySelector<HTMLButtonElement>('[data-sp-fall-action="play"]')!.textContent = state.playing ? '暂停' : '播放';
    this.root.querySelector<HTMLInputElement>('[data-sp-fall-input="angle"]')!.value = String(state.angle);
    const direction = this.root.querySelector<HTMLInputElement>('[data-sp-fall-input="direction"]')!;
    if (document.activeElement !== direction) direction.value = String(Math.round(state.direction * 10) / 10);
  }

  dispose(): void { this.close(); this.events.abort(); this.root.remove(); }
}
