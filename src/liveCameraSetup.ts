import { liveCameraFields, validateLiveCameraPose, type LiveCameraPose } from './liveCameraTypes';
import './liveCameraSetup.css';

type Context = { projectId: string; actorId: string; canEdit: boolean };
type Options = { capturePose: () => LiveCameraPose; getContext: () => Context | null; onSaved?: () => void };
type Camera = { id: string; name: string };
type Draft = Record<keyof LiveCameraPose, string>;

async function request<T>(url: string, init: RequestInit) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(typeof error?.error === 'string' ? error.error : typeof error?.message === 'string' ? error.message : '摄像头服务暂时不可用，请重试。');
  }
  return response.json() as Promise<T>;
}

export class LiveCameraSetup {
  private session?: AbortController;
  private contextKey = '';
  private drafts = new Map<string, Draft>();

  constructor(private readonly host: HTMLElement, private readonly options: Options) {}

  private context() {
    const value = this.options.getContext();
    return value?.projectId === 'safety:project' && value.actorId ? value : null;
  }

  syncContext() {
    if (this.session && JSON.stringify(this.context()) !== this.contextKey) void this.open();
  }

  close() {
    this.session?.abort();
    this.session = undefined;
    this.contextKey = '';
    this.drafts.clear();
    this.host.replaceChildren();
  }

  async open(cameraId?: string) {
    this.close();
    const session = this.session = new AbortController();
    const signal = session.signal;
    const context = this.context();
    this.contextKey = JSON.stringify(context);
    const current = () => !signal.aborted && this.contextKey === JSON.stringify(this.context());
    this.host.innerHTML = `<div class="live-camera-setup">
      <p class="live-camera-status" role="status" aria-live="polite"></p>
      <button type="button" class="secondary" data-reload hidden>重新载入机位</button>
      <form hidden>
        <label>摄像头<select name="camera"></select></label>
        <fieldset>
          <p class="hint">在三维场景中移到摄像头的安装位置，调整朝向，再取用当前视角。也可以直接填写测得的机位参数。</p>
          <button type="button" class="secondary" data-capture>取用当前视角</button>
          <div class="live-camera-fields">${liveCameraFields.map(({ key, label, min, max }) =>
            `<label>${label}<input name="${key}" type="number" step="any" min="${min}" max="${max}" required /></label>`).join('')}</div>
          <p class="hint">朝向以正北为 0°，顺时针增加。俯视时俯仰为负值。投影距离沿镜头轴线量取。</p>
          <button type="submit" class="primary">保存机位</button>
        </fieldset>
      </form></div>`;
    const status = this.host.querySelector<HTMLElement>('[role=status]')!;
    const reload = this.host.querySelector<HTMLButtonElement>('[data-reload]')!;
    const form = this.host.querySelector('form')!;
    const selector = form.querySelector('select')!;
    const controls = form.querySelector('fieldset')!;
    const say = (message: string, failed = false) => {
      status.textContent = message;
      status.classList.toggle('is-error', failed);
    };
    reload.onclick = () => { void this.open(selector.value || cameraId); };
    if (!context) { say('当前项目或账号没有摄像头访问权限。'); return; }
    say('正在读取摄像头和机位…');
    try {
      const [sources, saved] = await Promise.all([
        request<{ cameras: Camera[] }>('/api/live-cameras', { signal }),
        request<{ poses: Record<string, LiveCameraPose>; revisions: Record<string, string> }>('/api/live-camera-poses', { signal }),
      ]);
      if (!current()) return;
      if (!sources.cameras.length) {
        say('当前项目尚未接入摄像头。');
        reload.hidden = false;
        return;
      }
      const poses = new Map(Object.entries(saved.poses));
      const revisions = new Map(Object.entries(saved.revisions));
      for (const camera of sources.cameras) selector.add(new Option(camera.name, camera.id));
      if (cameraId && sources.cameras.some(camera => camera.id === cameraId)) selector.value = cameraId;
      const field = (key: keyof LiveCameraPose) => form.elements.namedItem(key) as HTMLInputElement;
      const rememberDraft = () => {
        this.drafts.set(selector.value, Object.fromEntries(liveCameraFields.map(({ key }) => [key, field(key).value])) as Draft);
      };
      const showSelection = () => {
        const pose = poses.get(selector.value);
        const draft = this.drafts.get(selector.value);
        for (const { key } of liveCameraFields) field(key).value = draft?.[key] ?? (pose ? String(pose[key]) : '');
        controls.disabled = !context.canEdit;
        reload.hidden = true;
        if (!context.canEdit) say(pose ? '当前账号可查看此机位。' : '此摄像头待设置机位，请联系有编辑权限的项目成员。');
        else say(draft ? '此机位有未保存的调整。' : pose ? '已载入此摄像头的机位。' : '此摄像头待设置机位。');
      };
      selector.onchange = showSelection;
      controls.oninput = () => { rememberDraft(); say('此机位有未保存的调整。'); };
      form.querySelector<HTMLButtonElement>('[data-capture]')!.onclick = () => {
        if (!current() || !context.canEdit) return;
        try {
          const captured = validateLiveCameraPose(this.options.capturePose());
          const distance = field('distance').valueAsNumber;
          for (const { key } of liveCameraFields) {
            if (key === 'distance' && Number.isFinite(distance)) continue;
            field(key).value = String(captured[key]);
          }
          rememberDraft();
          say('已取用当前三维视角，可微调后保存。');
        } catch (error) { say((error as Error).message, true); }
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (!current() || !context.canEdit || controls.disabled) return;
        const id = selector.value;
        const previous = revisions.get(id);
        try {
          const pose = validateLiveCameraPose(Object.fromEntries(liveCameraFields.map(({ key }) => [key, field(key).valueAsNumber])));
          selector.disabled = controls.disabled = true;
          say('正在保存机位…');
          const result = await request<{ pose: LiveCameraPose; revision: string }>(`/api/live-camera-poses/${encodeURIComponent(id)}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Cesium-Library': '1',
              ...(previous ? { 'If-Match': `"${previous}"` } : { 'If-None-Match': '*' }) },
            signal, body: JSON.stringify(pose),
          });
          if (!current()) return;
          poses.set(id, result.pose);
          revisions.set(id, result.revision);
          this.drafts.delete(id);
          reload.hidden = true;
          say('机位已保存，可在展示页选择「现场实况」查看。');
          this.options.onSaved?.();
        } catch (error) {
          if (current()) { say((error as Error).message, true); reload.hidden = false; }
        } finally {
          if (current()) { selector.disabled = false; controls.disabled = !context.canEdit; }
        }
      };
      form.hidden = false;
      showSelection();
    } catch (error) {
      if (current()) { say((error as Error).message, true); reload.hidden = false; }
    }
  }
}
