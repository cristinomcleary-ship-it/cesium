import type { LiveCameraPose } from './liveCameraTypes';
import type { LiveCameraProjection } from './liveCameraProjection';

type Access = { projectId: string; actorId: string; canEdit: boolean };
type Hooks = {
  ready: () => Promise<void>;
  access: () => Access | null;
  beginCamera: () => void;
  endCamera: () => void;
  configure: (id?: string) => void;
};

export class LiveCameraDisplay {
  private readonly panel: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly select: HTMLSelectElement;
  private readonly retry: HTMLButtonElement;
  private readonly setup: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly events = new AbortController();
  private request?: AbortController;
  private poses = new Map<string, LiveCameraPose>();
  private context?: string;
  private ownsCamera = false;
  private loading = false;

  constructor(root: HTMLElement, private readonly projection: LiveCameraProjection, private readonly hooks: Hooks) {
    this.panel = root.querySelector('[data-sp-live-panel]')!;
    this.toggle = root.querySelector('[data-sp-live]')!;
    this.select = root.querySelector('[data-sp-camera]')!;
    this.retry = root.querySelector('[data-sp-camera-retry]')!;
    this.setup = root.querySelector('[data-sp-camera-setup]')!;
    this.status = root.querySelector('[data-sp-camera-status]')!;
    const options = { signal: this.events.signal };
    this.select.addEventListener('change', () => this.showCamera(), options);
    this.retry.addEventListener('click', () => void this.open(this.select.value), options);
    this.setup.addEventListener('click', () => this.hooks.configure(this.select.value || undefined), options);
  }

  get isOpen(): boolean { return !this.panel.hidden; }

  private contextKey(access: Access): string { return JSON.stringify([access.projectId, access.actorId]); }

  syncContext(): void {
    if (!this.isOpen || !this.context) return;
    const access = this.hooks.access();
    if (!access || this.context !== this.contextKey(access)) this.close();
    else this.setup.hidden = !access.canEdit || this.select.options.length === 0;
  }

  async open(preferredId?: string): Promise<void> {
    this.close();
    this.panel.hidden = false;
    this.toggle.setAttribute('aria-pressed', 'true');
    this.toggle.setAttribute('aria-expanded', 'true');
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
      const [catalog, positions] = await Promise.all(['/api/live-cameras', '/api/live-camera-poses'].map(async url => {
        const response = await fetch(url, { signal: request.signal, cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error(response.status === 403 || response.status === 401
          ? '当前账号没有本项目的现场监控权限。' : '监控清单或机位读取失败，请重新连接。');
        return response.json();
      }));
      if (request.signal.aborted) return;
      const cameras = catalog.cameras as { id: string; name: string }[];
      this.poses = new Map(Object.entries(positions.poses));
      this.select.replaceChildren(...cameras.map(({ id, name }) => new Option(name + (this.poses.has(id) ? '' : '（待设机位）'), id)));
      this.select.disabled = !cameras.length;
      this.setup.hidden = !access.canEdit || !cameras.length;
      if (!cameras.length) {
        this.status.textContent = '本机尚未接入摄像头。';
        this.retry.hidden = false;
        return;
      }
      this.select.value = (cameras.find(c => c.id === preferredId) ?? cameras.find(c => this.poses.has(c.id)) ?? cameras[0]).id;
      this.showCamera();
    } catch (error) {
      if (!request.signal.aborted) {
        this.status.textContent = error instanceof Error ? error.message : '读取现场监控失败。';
        this.retry.hidden = false;
      }
    } finally { if (this.request === request) this.loading = false; }
  }

  private releaseCamera(): void {
    this.projection.close();
    if (this.ownsCamera) { this.ownsCamera = false; this.hooks.endCamera(); }
  }

  private showCamera(): void {
    const id = this.select.value;
    const pose = this.poses.get(id);
    this.retry.hidden = true;
    if (!pose) {
      this.releaseCamera();
      this.status.textContent = '该摄像头尚未设置机位。请在工作台的“监控机位”中标定。';
      return;
    }
    try {
      if (!this.ownsCamera) { this.hooks.beginCamera(); this.ownsCamera = true; }
      this.projection.open(id, pose, (state, message) => {
        if (!this.isOpen || this.select.value !== id) return;
        this.status.textContent = state === 'live' ? '直播中' : state === 'connecting' ? '正在连接摄像头…' : message || '直播已中断。';
        if (state === 'error') { this.releaseCamera(); this.retry.hidden = false; }
      });
    } catch (error) {
      this.releaseCamera();
      this.status.textContent = error instanceof Error ? error.message : '机位投影失败。';
      this.retry.hidden = false;
    }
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
    this.poses.clear();
    this.select.replaceChildren();
    this.select.disabled = true;
    this.retry.hidden = this.setup.hidden = true;
    this.toggle.setAttribute('aria-pressed', 'false');
    this.toggle.setAttribute('aria-expanded', 'false');
  }

  dispose(): void { this.close(); this.events.abort(); }
}
