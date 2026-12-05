import type { Viewer } from 'cesium';
import { maximumLiveCameraStreams, type LiveCameraPose } from './liveCameraTypes';
import { LiveCameraProjection, type LiveCameraStatus } from './liveCameraProjection';
import { LiveCameraWindows } from './liveCameraWindows';

type Access = { projectId: string; actorId: string; canEdit: boolean };
type Hooks = {
  ready: () => Promise<void>;
  access: () => Access | null;
  beginCamera: () => void;
  endCamera: () => void;
  configure: (id?: string) => void;
};
type Source = { id: string; name: string };
type Feed = { projection: LiveCameraProjection; canvas: HTMLCanvasElement; state: LiveCameraStatus; message?: string };

async function readCatalogPart<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error(response.status === 403 || response.status === 401
    ? '当前账号没有本项目的现场监控权限。' : '监控清单或机位读取失败，请重新连接。');
  return response.json();
}

export class LiveCameraDisplay {
  private readonly panel: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly select: HTMLSelectElement;
  private readonly extra: HTMLSelectElement;
  private readonly extraLabel: HTMLElement;
  private readonly retry: HTMLButtonElement;
  private readonly setup: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly host: HTMLElement;
  private readonly windows: LiveCameraWindows;
  private readonly feeds = new Map<string, Feed>();
  private readonly events = new AbortController();
  private request?: AbortController;
  private cameras: Source[] = [];
  private poses = new Map<string, LiveCameraPose>();
  private context?: string;
  private selected?: string;
  private focused?: string;
  private spatial?: string;
  private loading = false;

  constructor(root: HTMLElement, private readonly viewer: Viewer, private readonly hooks: Hooks) {
    this.panel = root.querySelector('[data-sp-live-panel]')!;
    this.toggle = root.querySelector('[data-sp-live]')!;
    this.select = root.querySelector('[data-sp-camera]')!;
    this.extra = root.querySelector('[data-sp-camera-extra]')!;
    this.extraLabel = root.querySelector('[data-sp-extra-label]')!;
    this.retry = root.querySelector('[data-sp-camera-retry]')!;
    this.setup = root.querySelector('[data-sp-camera-setup]')!;
    this.status = root.querySelector('[data-sp-camera-status]')!;
    this.host = root.querySelector('[data-sp-camera-windows]')!;
    this.windows = new LiveCameraWindows(this.host, {
      onClose: id => this.removeWindow(id),
      onFocus: id => this.focus(id),
      onSpatial: id => this.toggleSpatial(id),
      onLayout: id => this.updateSpatialLayout(id),
      onRetry: id => this.reconnect(id),
    });
    const options = { signal: this.events.signal };
    this.select.addEventListener('change', () => this.switchCamera(this.select.value), options);
    this.extra.addEventListener('change', () => {
      if (this.extra.value) this.addWindow(this.extra.value, false);
      this.extra.value = '';
    }, options);
    this.retry.addEventListener('click', () => {
      if (this.selected) this.reconnect(this.selected);
      else void this.open();
    }, options);
    this.setup.addEventListener('click', () => this.hooks.configure(this.selected), options);
    root.addEventListener('scroll', () => { if (this.spatial) this.updateSpatialLayout(this.spatial); }, { ...options, passive: true, capture: true });
  }

  get isOpen(): boolean { return !this.panel.hidden; }

  private contextKey(access: Access): string { return JSON.stringify([access.projectId, access.actorId]); }

  syncContext(): void {
    if (!this.isOpen || !this.context) return;
    const access = this.hooks.access();
    if (!access || this.context !== this.contextKey(access)) this.close();
    else this.setup.hidden = !access.canEdit || !this.selected;
  }

  async open(): Promise<void> {
    this.close();
    this.panel.hidden = false;
    this.toggle.setAttribute('aria-pressed', 'true');
    this.toggle.setAttribute('aria-expanded', 'true');
    this.select.disabled = true;
    this.status.textContent = '正在读取工程和监控机位…';
    this.loading = true;
    const request = new AbortController();
    this.request = request;
    const initial = this.hooks.access();
    if (initial) this.context = this.contextKey(initial);
    try {
      await this.hooks.ready();
      if (request.signal.aborted) return;
      const access = this.hooks.access();
      if (!access) throw new Error('当前账号没有本项目的现场监控权限。');
      this.context = this.contextKey(access);
      const [catalog, positions] = await Promise.all([
        readCatalogPart<{ cameras: Source[] }>('/api/live-cameras', request.signal),
        readCatalogPart<{ poses: Record<string, LiveCameraPose> }>('/api/live-camera-poses', request.signal),
      ]);
      if (request.signal.aborted) return;
      this.cameras = catalog.cameras;
      this.poses = new Map(Object.entries(positions.poses));
      this.select.replaceChildren(...this.cameras.map(({ id, name }) => new Option(name + (this.poses.has(id) ? '' : '（待设机位）'), id)));
      this.select.disabled = !this.cameras.length;
      const first = this.cameras.find(camera => this.poses.has(camera.id)) ?? this.cameras[0];
      if (first) this.addWindow(first.id, true);
      else { this.status.textContent = '本机尚未接入摄像头。'; this.retry.hidden = false; }
    } catch (error) {
      if (!request.signal.aborted) {
        this.status.textContent = error instanceof Error ? error.message : '读取现场监控失败。';
        this.retry.hidden = false;
      }
    } finally { if (this.request === request) this.loading = false; }
  }

  private showSelected(id: string): void {
    this.selected = this.select.value = id;
    const feed = this.feeds.get(id);
    if (!feed) return;
    const state = feed.state === 'error' ? feed.message || '直播已中断。' : feed.state === 'live' ? '直播中' : '正在连接摄像头…';
    this.status.textContent = this.poses.has(id) ? state : state + ' · 尚未设置机位';
    this.retry.hidden = feed.state !== 'error';
    this.setup.hidden = !this.hooks.access()?.canEdit;
  }

  private updateAddOptions(): void {
    const available = this.cameras.filter(camera => !this.feeds.has(camera.id));
    this.extra.replaceChildren(new Option('选择摄像头', ''), ...available.map(c => new Option(c.name, c.id)));
    this.extraLabel.hidden = !available.length || this.feeds.size >= maximumLiveCameraStreams;
  }

  private addWindow(id: string, navigate: boolean): void {
    const source = this.cameras.find(item => item.id === id);
    if (!source || this.feeds.has(id) || this.feeds.size >= maximumLiveCameraStreams) return;
    const canvas = this.windows.add(id, source.name);
    const feed: Feed = { canvas, projection: new LiveCameraProjection(this.viewer), state: 'connecting' };
    this.feeds.set(id, feed);
    this.windows.setCalibrated(id, this.poses.has(id));
    if (navigate || !this.selected) this.showSelected(id);
    this.updateAddOptions();
    this.startFeed(id, feed, navigate);
  }

  private startFeed(id: string, feed: Feed, navigate: boolean): void {
    const changed = (state: LiveCameraStatus, message?: string) => {
      if (this.feeds.get(id) !== feed) return;
      feed.state = state;
      feed.message = message;
      this.windows.setStatus(id, state, message);
      if (state === 'error' && this.focused === id) this.releaseCamera();
      if (this.selected === id) this.showSelected(id);
    };
    try {
      feed.projection.open(id, this.poses.get(id), changed, { imageCanvas: feed.canvas, spatial: false, navigate: false });
      if (navigate && this.poses.has(id)) this.focus(id);
    } catch (error) { feed.projection.close(); changed('error', error instanceof Error ? error.message : '直播连接失败。'); }
  }

  private reconnect(id: string): void {
    const feed = this.feeds.get(id);
    if (feed?.state !== 'error') return;
    this.startFeed(id, feed, !this.focused && this.feeds.size === 1);
  }

  private switchCamera(id: string): void {
    if (this.feeds.has(id)) {
      this.focus(id);
    } else {
      if (this.selected) this.dropFeed(this.selected);
      this.addWindow(id, true);
    }
  }

  private focus(id: string): boolean {
    const feed = this.feeds.get(id);
    if (!feed) return false;
    this.showSelected(id);
    if (!this.poses.has(id) || feed.state === 'error') return false;
    try {
      if (this.spatial && this.spatial !== id) this.leaveSpatial();
      if (!this.focused) this.hooks.beginCamera();
      this.focused = id;
      feed.projection.focus();
      return true;
    } catch (error) {
      this.releaseCamera();
      this.status.textContent = error instanceof Error ? error.message : '机位定位失败。';
      return false;
    }
  }

  private updateSpatialLayout(id: string): void {
    if (this.spatial !== id) return;
    const rect = this.windows.contentLayout(id);
    const host = this.host.getBoundingClientRect();
    const map = this.viewer.canvas.getBoundingClientRect();
    if (!rect || !host.width || !host.height || !map.width || !map.height) return;
    this.feeds.get(id)?.projection.setSpatialLayout({
      x: (host.left - map.left + rect.x * host.width) / map.width,
      y: (host.top - map.top + rect.y * host.height) / map.height,
      width: rect.width * host.width / map.width,
      height: rect.height * host.height / map.height,
    });
  }

  private toggleSpatial(id: string): void {
    if (this.spatial === id) { this.leaveSpatial(); return; }
    if (!this.focus(id)) return;
    this.spatial = id;
    try {
      this.windows.setSpatial(id);
      this.updateSpatialLayout(id);
      this.feeds.get(id)!.projection.setSpatial(true);
    } catch {
      this.leaveSpatial();
      this.status.textContent = '空间投影暂时不可用，已恢复窗口直播。';
    }
  }

  private leaveSpatial(): void {
    if (!this.spatial) return;
    this.feeds.get(this.spatial)?.projection.setSpatial(false);
    this.spatial = undefined;
    this.windows.setSpatial(undefined);
  }

  private releaseCamera(): void {
    this.leaveSpatial();
    if (this.focused) { this.focused = undefined; this.hooks.endCamera(); }
  }

  private dropFeed(id: string): void {
    if (this.focused === id) this.releaseCamera();
    this.feeds.get(id)?.projection.close();
    this.feeds.delete(id);
    this.windows.remove(id);
  }

  private removeWindow(id: string): void {
    if (this.feeds.size === 1) { this.close(); return; }
    this.dropFeed(id);
    if (this.selected === id) this.showSelected(this.feeds.keys().next().value!);
    this.updateAddOptions();
  }

  cancelPending(): void { if (this.loading) this.close(); }

  close(): void {
    if (!this.isOpen) return;
    this.panel.hidden = true;
    this.request?.abort();
    this.request = undefined;
    this.loading = false;
    this.context = undefined;
    this.releaseCamera();
    for (const feed of this.feeds.values()) feed.projection.close();
    this.feeds.clear();
    this.windows.clear();
    this.cameras = [];
    this.poses.clear();
    this.selected = undefined;
    this.select.replaceChildren();
    this.extra.replaceChildren();
    this.select.disabled = true;
    this.extraLabel.hidden = this.retry.hidden = this.setup.hidden = true;
    this.toggle.setAttribute('aria-pressed', 'false');
    this.toggle.setAttribute('aria-expanded', 'false');
  }

  dispose(): void { this.close(); this.windows.dispose(); this.events.abort(); }
}
