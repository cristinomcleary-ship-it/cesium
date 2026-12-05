import { arrangeCameraWindows, constrainCameraWindow, type CameraWindowRect } from './liveCameraWindowLayout';
import type { LiveCameraStatus } from './liveCameraProjection';
import { workbenchIcon } from './workbenchIcons';
import './liveCameraWindows.css';

type Callbacks = {
  onClose(id: string): void;
  onFocus(id: string): void;
  onSpatial(id: string): void;
  onLayout(id: string, rect: CameraWindowRect): void;
  onRetry?(id: string): void;
};
type Monitor = {
  id: string; name: string; root: HTMLElement; image: HTMLElement; canvas: HTMLCanvasElement;
  status: HTMLElement; retry: HTMLButtonElement; focus: HTMLButtonElement; spatial: HTMLButtonElement;
  rect: CameraWindowRect; manual?: CameraWindowRect; events: AbortController;
};

export class LiveCameraWindows {
  private readonly monitors = new Map<string, Monitor>();
  private readonly resize: ResizeObserver;
  private top = 0;

  constructor(private readonly host: HTMLElement, private readonly callbacks: Callbacks) {
    host.classList.add('live-camera-windows');
    this.resize = new ResizeObserver(() => this.reflow());
    this.resize.observe(host);
  }

  add(id: string, name: string): HTMLCanvasElement {
    const existing = this.monitors.get(id);
    if (existing) return existing.canvas;
    const root = document.createElement('section');
    root.className = 'live-camera-window';
    root.dataset.cameraWindow = id;
    root.dataset.spatial = 'false';
    root.setAttribute('aria-label', name);
    root.innerHTML = `
      <header class="lcw-bar">
        <button type="button" class="lcw-move" data-camera-move><i aria-hidden="true"></i><span></span></button>
        <button type="button" data-camera-focus>${workbenchIcon('gis')}</button>
        <button type="button" data-camera-spatial aria-pressed="false">${workbenchIcon('cube')}</button>
        <button type="button" data-camera-close><span aria-hidden="true">×</span></button>
      </header>
      <div class="lcw-image"><canvas></canvas><div class="lcw-notice"><span role="status"></span><button type="button" data-camera-retry hidden>重新连接</button></div></div>
      <button type="button" data-camera-resize><i aria-hidden="true"></i></button>`;
    const button = (action: string, label: string) => {
      const node = root.querySelector<HTMLButtonElement>(`[data-camera-${action}]`)!;
      node.title = label;
      node.setAttribute('aria-label', name + ' · ' + label);
      return node;
    };
    const move = button('move', '拖动或使用方向键移动画面');
    move.querySelector('span')!.textContent = name;
    const resize = button('resize', '拖动或使用方向键缩放画面');
    const monitor: Monitor = {
      id, name, root, image: root.querySelector('.lcw-image')!, canvas: root.querySelector('canvas')!,
      status: root.querySelector('[role=status]')!, retry: root.querySelector('[data-camera-retry]')!,
      focus: button('focus', '定位到机位'), spatial: button('spatial', '切换至空间投影'),
      rect: { x: .25, y: .25, width: .5, height: .5 }, events: new AbortController(),
    };
    monitor.canvas.setAttribute('aria-label', name + '实时画面');
    const options = { signal: monitor.events.signal };
    const bringForward = () => { root.style.zIndex = String(++this.top); };
    root.addEventListener('pointerdown', bringForward, options);
    root.addEventListener('focusin', bringForward, options);
    button('close', '关闭画面').addEventListener('click', () => this.callbacks.onClose(id), options);
    monitor.focus.addEventListener('click', () => this.callbacks.onFocus(id), options);
    monitor.spatial.addEventListener('click', () => this.callbacks.onSpatial(id), options);
    monitor.retry.addEventListener('click', () => this.callbacks.onRetry?.(id), options);
    this.installAdjustment(monitor, move, 'move');
    this.installAdjustment(monitor, resize, 'resize');
    this.monitors.set(id, monitor);
    this.host.append(root);
    bringForward();
    this.setStatus(id, 'connecting');
    this.reflow();
    return monitor.canvas;
  }

  private installAdjustment(monitor: Monitor, handle: HTMLButtonElement, action: 'move' | 'resize') {
    const options = { signal: monitor.events.signal };
    let drag: { id: number; x: number; y: number; rect: CameraWindowRect } | undefined;
    const adjust = (start: CameraWindowRect, dx: number, dy: number) => {
      const bounds = this.host.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const rect = { ...start };
      if (action === 'move') { rect.x += dx / bounds.width; rect.y += dy / bounds.height; }
      else {
        rect.width = Math.min(1 - rect.x, rect.width + dx / bounds.width);
        rect.height = Math.min(1 - rect.y, rect.height + dy / bounds.height);
      }
      monitor.manual = constrainCameraWindow(rect, bounds);
      this.apply(monitor, monitor.manual);
    };
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, rect: { ...monitor.rect } };
    }, options);
    handle.addEventListener('pointermove', event => {
      if (drag?.id === event.pointerId) adjust(drag.rect, event.clientX - drag.x, event.clientY - drag.y);
    }, options);
    const release = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      drag = undefined;
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    };
    handle.addEventListener('pointerup', release, options);
    handle.addEventListener('pointercancel', release, options);
    handle.addEventListener('lostpointercapture', release, options);
    handle.addEventListener('keydown', event => {
      const step = event.shiftKey ? 40 : 8;
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
      if (!dx && !dy) return;
      event.preventDefault(); event.stopPropagation();
      adjust(monitor.rect, dx, dy);
    }, options);
  }

  private apply(monitor: Monitor, rect: CameraWindowRect) {
    monitor.rect = rect;
    const style = monitor.root.style;
    style.left = `${rect.x * 100}%`; style.top = `${rect.y * 100}%`;
    style.width = `${rect.width * 100}%`; style.height = `${rect.height * 100}%`;
    this.callbacks.onLayout(monitor.id, { ...rect });
  }

  private reflow() {
    if (!this.monitors.size) return;
    const bounds = this.host.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const monitors = [...this.monitors.values()];
    const rectangles = arrangeCameraWindows(monitors.map(m => m.manual), bounds);
    monitors.forEach((m, index) => this.apply(m, rectangles[index]));
  }

  layout(id: string): CameraWindowRect { return { ...this.require(id).rect }; }

  contentLayout(id: string): CameraWindowRect {
    const monitor = this.require(id);
    const bounds = this.host.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return { ...monitor.rect };
    const inner = monitor.image.getBoundingClientRect();
    return { x: (inner.left - bounds.left) / bounds.width, y: (inner.top - bounds.top) / bounds.height,
      width: inner.width / bounds.width, height: inner.height / bounds.height };
  }

  private require(id: string): Monitor {
    const monitor = this.monitors.get(id);
    if (!monitor) throw new Error('所选监控窗口已关闭。');
    return monitor;
  }

  setStatus(id: string, state: LiveCameraStatus, message?: string): void {
    const monitor = this.monitors.get(id);
    if (!monitor) return;
    monitor.root.dataset.status = state;
    monitor.status.textContent = message || (state === 'error' ? '直播已中断' : state === 'live' ? '直播中' : '正在连接…');
    monitor.retry.hidden = state !== 'error' || !this.callbacks.onRetry;
  }

  setCalibrated(id: string, calibrated: boolean): void {
    const monitor = this.monitors.get(id);
    if (!monitor) return;
    monitor.focus.disabled = monitor.spatial.disabled = !calibrated;
    this.updateSpatialControl(monitor);
    monitor.focus.title = calibrated ? '定位到机位' : '请先设置摄像头机位';
  }

  setSpatial(id: string | undefined): void {
    for (const monitor of this.monitors.values()) {
      monitor.root.dataset.spatial = String(id === monitor.id);
      this.updateSpatialControl(monitor);
    }
  }

  private updateSpatialControl(monitor: Monitor) {
    const spatial = monitor.root.dataset.spatial === 'true';
    const label = monitor.spatial.disabled ? '请先设置摄像头机位' : spatial ? '返回监控窗口' : '切换至空间投影';
    monitor.spatial.title = label;
    monitor.spatial.setAttribute('aria-label', monitor.name + ' · ' + label);
    monitor.spatial.setAttribute('aria-pressed', String(spatial));
  }

  remove(id: string): void {
    const monitor = this.monitors.get(id);
    if (!monitor) return;
    monitor.events.abort(); monitor.root.remove();
    this.monitors.delete(id);
    this.reflow();
  }

  clear(): void {
    for (const monitor of this.monitors.values()) { monitor.events.abort(); monitor.root.remove(); }
    this.monitors.clear();
    this.top = 0;
  }

  dispose(): void { this.resize.disconnect(); this.clear(); }
}
