import { addVideoOverlayWebmDuration, videoOverlayExportFileName } from './videoOverlayExport';

type Phase = 'idle' | 'choosing' | 'recording' | 'finishing';
type Clip = { url: string; filename: string; duration: number; bytes: number };
const clock = (seconds: number) => [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':');

/** Captures the browser-selected display surface, including the presentation's DOM and camera windows. */
export class PresentationScreenRecorder {
  private phase: Phase = 'idle';
  private stream?: MediaStream;
  private encoder?: MediaRecorder;
  private clip?: Clip;
  private started = 0;
  private generation = 0;
  private finalTimer?: number;
  private message = '';
  private showPanel = false;
  private onDisplay = false;
  private readonly toggle: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly preview: HTMLVideoElement;
  private readonly download: HTMLAnchorElement;
  private readonly actions: HTMLElement;
  private readonly status: HTMLElement;
  private readonly listeners = new AbortController();

  constructor(private readonly host: HTMLElement) {
    host.innerHTML = `<button type="button" class="sp-record-toggle" data-sp-record aria-expanded="false"><i aria-hidden="true"></i><span>录屏</span></button>
      <section class="sp-record-panel" hidden aria-label="平台录屏">
        <div class="sp-record-heading"><strong>平台录屏</strong><button type="button" data-rec="close" aria-label="收起录屏面板">收起</button></div>
        <p role="status" data-record-status></p>
        <video controls playsinline preload="metadata" aria-label="录屏预览" hidden></video>
        <div class="sp-record-actions" hidden><button type="button" data-rec="preview">预览</button><a download>导出视频</a><button type="button" data-rec="again">重新录制</button><small>重新录制成功后将替换当前片段。</small></div>
      </section>`;
    this.toggle = host.querySelector('[data-sp-record]')!;
    this.panel = host.querySelector('section')!;
    this.preview = host.querySelector('video')!;
    this.download = host.querySelector('a')!;
    this.actions = host.querySelector('.sp-record-actions')!;
    this.status = host.querySelector('[data-record-status]')!;
    const options = {signal: this.listeners.signal};
    this.toggle.addEventListener('click', () => {
      if (this.phase === 'recording') this.stop();
      else if (this.phase === 'idle' && !this.clip) void this.start();
      else { this.showPanel = !this.showPanel; this.render(); }
    }, options);
    host.querySelector('[data-rec="close"]')!.addEventListener('click', () => this.dismiss(), options);
    host.querySelector('[data-rec="again"]')!.addEventListener('click', () => { void this.start(); }, options);
    host.querySelector('[data-rec="preview"]')!.addEventListener('click', () => {
      if (!this.clip) return;
      this.preview.src = this.clip.url;
      this.preview.hidden = false;
      void this.preview.play().catch(() => { /* Native controls can start paused playback. */ });
    }, options);
    this.render();
  }

  private render(): void {
    const recording = this.phase === 'recording';
    this.host.hidden = !this.onDisplay && this.phase === 'idle' && !this.clip && !this.showPanel;
    this.host.dataset.phase = this.phase;
    this.toggle.querySelector('span')!.textContent = recording ? '结束录屏' : this.phase === 'choosing' ? '待授权' :
      this.phase === 'finishing' ? '处理中' : this.clip ? '录屏结果' : '录屏';
    this.toggle.dataset.compactLabel = recording ? '结束' : this.phase === 'finishing' ? '处理' : this.phase === 'choosing' ? '授权' : this.clip ? '片段' : '录屏';
    this.toggle.title = recording ? '结束录屏' : this.clip ? '查看和导出本次录屏' : '在浏览器共享对话框中选择当前标签页或窗口';
    this.toggle.setAttribute('aria-label', recording ? '结束录屏' : this.phase === 'idle' && !this.clip ? '开始录屏' : this.toggle.textContent!);
    this.toggle.disabled = this.phase === 'finishing' || this.phase === 'choosing';
    this.panel.hidden = !this.showPanel;
    this.toggle.setAttribute('aria-expanded', String(!this.panel.hidden));
    this.status.textContent = this.message;
    this.actions.hidden = !this.clip || this.phase !== 'idle';
    if (this.clip) { this.download.href = this.clip.url; this.download.download = this.clip.filename; }
    else this.download.removeAttribute('href');
    if (this.panel.hidden || this.actions.hidden) this.hidePreview();
  }

  private hidePreview(): void {
    if (this.preview.hidden) return;
    this.preview.pause(); this.preview.hidden = true;
    this.preview.removeAttribute('src'); this.preview.load();
  }

  dismiss(): boolean {
    if (!this.showPanel) return false;
    this.showPanel = false; this.render();
    if (!this.host.hidden && !this.toggle.disabled) this.toggle.focus({preventScroll:true});
    return true;
  }

  setActive(active: boolean): void {
    this.onDisplay = active;
    this.showPanel = false;
    this.render();
  }

  get hasActiveCapture(): boolean { return this.phase !== 'idle'; }

  private clipInfo(): string {
    if (!this.clip) return '';
    return `已录制 ${clock(this.clip.duration)} · ${(this.clip.bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  private async start(): Promise<void> {
    if (this.phase !== 'idle' || this.host.hidden) return;
    const generation = ++this.generation;
    this.phase = 'choosing'; this.showPanel = true;
    this.message = '请选择当前标签页或窗口并共享。录屏不含声音，返回工作台后会继续录制。'; this.render();
    try {
      if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined')
        throw new Error('此浏览器未提供屏幕录制，请使用桌面版 Edge 或 Chrome。');
      const choices = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
      const mimeType = choices.find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('浏览器未提供可导出的视频编码。');
      const options = {video: {displaySurface:'browser', frameRate:30}, audio:false, preferCurrentTab:true, selfBrowserSurface:'include'};
      const stream = await navigator.mediaDevices.getDisplayMedia(options);
      if (generation !== this.generation) { for (const track of stream.getTracks()) track.stop(); return; }
      this.stream = stream;
      const video = stream.getVideoTracks()[0];
      if (!video || video.readyState === 'ended') throw new Error('共享画面已关闭，请重新录制。');
      video.addEventListener('ended', () => { if (this.stream === stream) this.stop(); }, {once:true});
      this.beginEncoding(stream, mimeType);
    } catch (error) {
      const denied = error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError');
      this.fail(generation, denied ? '未获得屏幕共享权限，可重新发起录屏。' : error instanceof Error ? error.message : '无法开始录屏，请重试。');
    }
  }

  private beginEncoding(stream: MediaStream, mimeType: string): void {
    const generation = this.generation;
    const encoder = new MediaRecorder(stream, {mimeType, videoBitsPerSecond: 5_000_000});
    this.encoder = encoder;
    const parts: Blob[] = [], batch: Blob[] = [];
    encoder.ondataavailable = event => {
      if (generation !== this.generation || !event.data.size) return;
      batch.push(event.data);
      // Group immutable blob references without reading the video into the JS heap.
      if (batch.length >= 60) parts.push(new Blob(batch.splice(0)));
    };
    encoder.onerror = () => this.fail(generation, '录屏编码失败，请重试。');
    encoder.onstop = () => { void this.finish(generation, parts.concat(batch), encoder.mimeType || mimeType); };
    encoder.start(1000);
    this.started = performance.now(); this.phase = 'recording'; this.showPanel = false;
    this.message = ''; this.render();
  }

  private stop(): void {
    if (this.phase !== 'recording') return;
    const generation = this.generation;
    this.phase = 'finishing';
    this.render();
    try {
      if (this.encoder?.state === 'recording') this.encoder.stop();
      this.stopTracks();
      this.finalTimer = window.setTimeout(() => this.fail(generation, '视频编码结束超时，请重新录制。'), 12_000);
    } catch { this.fail(generation, '录屏未能正常结束，请重新录制。'); }
  }

  private async finish(generation: number, chunks: Blob[], mimeType: string): Promise<void> {
    if (generation !== this.generation) return;
    const duration = (performance.now() - this.started) / 1000;
    this.releaseCapture(); this.phase = 'finishing';
    try {
      if (!chunks.length) throw new Error('这次未录到画面，请开始录屏后稍候再停止。');
      const blob = await addVideoOverlayWebmDuration(new Blob(chunks, {type:mimeType}), duration);
      if (generation !== this.generation) return;
      const filename = videoOverlayExportFileName('展示录屏-' + new Date().toISOString().replace(/[:.]/g, '-'), mimeType);
      this.clearClip();
      this.clip = {url:URL.createObjectURL(blob), filename, duration, bytes:blob.size};
      this.message = [this.message, this.clipInfo()].filter(Boolean).join(' ');
      this.phase = 'idle'; this.showPanel = true; this.render();
    } catch (error) { this.fail(generation, error instanceof Error ? error.message : '生成视频失败，请重新录制。'); }
  }

  private stopTracks(): void {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
  }

  private releaseEncoder(): void {
    window.clearTimeout(this.finalTimer);
    if (this.encoder) {
      this.encoder.ondataavailable = this.encoder.onerror = this.encoder.onstop = null;
      if (this.encoder.state !== 'inactive') this.encoder.stop();
      this.encoder = undefined;
    }
  }

  private releaseCapture(): void { this.releaseEncoder(); this.stopTracks(); }

  private fail(generation: number, message: string): void {
    if (generation !== this.generation) return;
    this.generation++; this.releaseCapture(); this.phase = 'idle';
    this.message = message + (this.clip ? ' 上次录屏仍可预览和导出。' : '');
    this.showPanel = true; this.render();
  }

  private clearClip(): void {
    this.hidePreview();
    if (this.clip) URL.revokeObjectURL(this.clip.url);
    this.clip = undefined;
  }

  contextChanged(): void {
    // The new account/project may keep sharing, but cannot export frames from the old scope.
    this.clearClip();
    if (this.phase === 'choosing') { this.render(); return; }
    const stream = this.stream, mimeType = this.encoder?.mimeType;
    if (this.phase !== 'recording' || !stream || !mimeType) { this.reset(); return; }
    const generation = ++this.generation;
    this.releaseEncoder();
    try {
      this.beginEncoding(stream, mimeType);
      this.message = '已切换账号、工程或权限，录像仅包含切换后的画面。';
    } catch { this.fail(generation, '当前共享画面无法继续编码，请重新录制。'); }
  }

  reset(): void {
    this.generation++; this.releaseCapture(); this.clearClip();
    this.phase = 'idle'; this.message = ''; this.showPanel = false; this.render();
  }

  dispose(): void { this.reset(); this.listeners.abort(); }
}
