import {
  ArcType, BoundingSphere, Cartesian3, Color, ConstantPositionProperty, HeadingPitchRange,
  Math as CesiumMath, Matrix4, Rectangle, SceneMode, Viewer,
} from 'cesium';
import { MachineryScene } from './machineryScene';
import { machineryPoseBeijingTime } from './machineryPoseRecorder';
import type { FieldReplayFrame } from './fieldReplayData';
import './fieldReplayDialog.css';

type ReplayOptions = {
  viewer: Viewer; mode: 'track' | 'pose'; title: string; empty: string;
  onClose?: () => void;
  load: (from: number, to: number, signal: AbortSignal) => Promise<{ frames: FieldReplayFrame[]; note?: string; empty?: string }>;
};
const displayTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const formatTime = (time: number) => displayTime.format(time) + '.' + String(new Date(time).getUTCMilliseconds()).padStart(3, '0');
const coordinates = (frame: FieldReplayFrame) => Cartesian3.fromDegrees(frame.position.longitude, frame.position.latitude);

/** Owns a separate map/model and clock. No replay frame reaches the active viewer or project editors. */
export class FieldReplayDialog {
  private readonly dialog = document.createElement('dialog');
  private readonly events = new AbortController();
  private query?: AbortController;
  private viewer?: Viewer;
  private models?: MachineryScene;
  private marker?: ConstantPositionProperty;
  private frames: FieldReplayFrame[] = [];
  private index = 0;
  private playing = false;
  private timer?: ReturnType<typeof setTimeout>;
  private speed = 1;
  private elapsed = 0;
  private started = 0;
  private closed = false;

  constructor(private readonly options: ReplayOptions) {
    this.dialog.className = 'field-replay';
    this.dialog.setAttribute('aria-label', options.title);
    this.dialog.innerHTML = `<header><h2></h2><button type="button" data-replay="close">关闭</button></header>
      <form class="field-replay-filter"><label>开始时间（北京时间）<input data-replay="from" type="datetime-local" step="1"></label>
      <label>结束时间（北京时间）<input data-replay="to" type="datetime-local" step="1"></label><button>筛选记录</button></form>
      <p class="field-replay-status" role="status"></p><div class="field-replay-map" aria-label="历史回放画面"></div>
      <footer hidden><output data-replay="time"></output><span data-replay="index"></span>
      <input data-replay="seek" type="range" min="0" step="1" aria-label="拖动至历史记录">
      <div class="field-replay-controls"><button type="button" data-replay="prev">上一条</button>
      <button type="button" data-replay="play">播放</button><button type="button" data-replay="next">下一条</button>
      <label>速度 <select data-replay="speed"><option>1×</option><option>2×</option><option>4×</option><option>16×</option></select></label></div>
      <p data-replay="detail"></p></footer>`;
    this.find('h2').textContent = options.title;
    this.dialog.addEventListener('close', () => this.close(), { signal: this.events.signal });
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.close(); }, { signal: this.events.signal });
    this.find('form').addEventListener('submit', event => { event.preventDefault(); void this.load(); }, { signal: this.events.signal });
    this.field('close').addEventListener('click', () => this.close(), { signal: this.events.signal });
    this.field('prev').addEventListener('click', () => this.seek(this.index - 1), { signal: this.events.signal });
    this.field('next').addEventListener('click', () => this.seek(this.index + 1), { signal: this.events.signal });
    this.field<HTMLInputElement>('seek').oninput = event => this.seek(Number((event.target as HTMLInputElement).value));
    this.field('play').addEventListener('click', () => {
      if (this.playing) this.pause();
      else {
        if (this.index === this.frames.length - 1) this.seek(0);
        this.playing = true; this.field('play').textContent = '暂停'; this.schedule();
      }
    }, { signal: this.events.signal });
    this.field<HTMLSelectElement>('speed').onchange = event => {
      if (this.playing) { clearTimeout(this.timer); this.elapsed += (performance.now() - this.started) * this.speed; }
      this.speed = parseInt((event.target as HTMLSelectElement).value, 10);
      if (this.playing) this.schedule();
    };
    document.body.append(this.dialog); this.dialog.showModal(); void this.load();
  }
  private find<T extends HTMLElement = HTMLElement>(selector: string): T { return this.dialog.querySelector<T>(selector)!; }
  private field<T extends HTMLElement = HTMLElement>(name: string): T { return this.find<T>(`[data-replay="${name}"]`); }
  private async load() {
    this.pause(); this.query?.abort();
    const query = new AbortController(); this.query = query; this.frames = []; this.index = 0; this.elapsed = 0;
    this.destroyViewer(); this.find('footer').hidden = true; this.find('.field-replay-map').hidden = true;
    const status = this.find('.field-replay-status'); status.textContent = '正在读取历史记录…';
    try {
      const fromInput = this.field<HTMLInputElement>('from'), toInput = this.field<HTMLInputElement>('to');
      if (!fromInput.validity.valid || !toInput.validity.valid) throw new Error('请输入有效的北京时间。');
      const start = machineryPoseBeijingTime(fromInput.value);
      const end = machineryPoseBeijingTime(toInput.value, true);
      const from = start ? Date.parse(start) : -8640000000000000, to = end ? Date.parse(end) : 8640000000000000;
      if (from > to) throw new Error('开始时间不能晚于结束时间。');
      const { frames, note, empty } = await this.options.load(from, to, query.signal);
      if (query.signal.aborted) return;
      if (!frames.length) { status.textContent = [empty ?? this.options.empty, note].filter(Boolean).join(' '); return; }
      this.frames = frames;
      const first = frames[0], last = frames[frames.length - 1];
      status.textContent = [`${formatTime(first.time)} 至 ${formatTime(last.time)} · 共 ${frames.length} 条`, note].filter(Boolean).join('。');
      this.find('.field-replay-map').hidden = false; this.find('footer').hidden = false;
      this.createViewer(); this.field<HTMLInputElement>('seek').max = String(frames.length - 1); this.showFrame(0);
    } catch (error) {
      if (query.signal.aborted) return;
      this.destroyViewer(); this.frames = []; this.find('.field-replay-map').hidden = true; this.find('footer').hidden = true;
      status.textContent = '回放未载入。' + (error instanceof Error ? error.message : String(error));
    }
  }
  private createViewer() {
    const track = this.options.mode === 'track', host = this.find('.field-replay-map');
    const viewer = new Viewer(host, { baseLayer: false, baseLayerPicker: false, animation: false, timeline: false,
      geocoder: false, homeButton: false, navigationHelpButton: false, sceneModePicker: false, fullscreenButton: false,
      selectionIndicator: false, infoBox: false, shouldAnimate: false, requestRenderMode: true, maximumRenderTimeChange: Infinity,
      sceneMode: track ? SceneMode.SCENE2D : SceneMode.SCENE3D });
    this.viewer = viewer;
    viewer.scene.backgroundColor = Color.fromCssColorString('#152c38');
    if (!track) {
      viewer.scene.globe.show = false;
      for (const item of [viewer.scene.skyAtmosphere, viewer.scene.skyBox, viewer.scene.sun, viewer.scene.moon]) {
        if (item) item.show = false;
      }
      this.models = new MachineryScene(viewer, { transitionMilliseconds: 0 }); return;
    }
    viewer.scene.globe.baseColor = Color.fromCssColorString('#273f49');
    const imagery = this.options.viewer.imageryLayers;
    for (let i = 0; i < imagery.length; i++) {
      const layer = imagery.get(i);
      if (layer.show && layer.ready && layer.imageryProvider) viewer.imageryLayers.addImageryProvider(layer.imageryProvider);
    }
    const positions = this.frames.map(coordinates);
    let start = 0;
    for (let i = 1; i <= positions.length; i++) {
      if (i < positions.length && this.frames[i].segment === this.frames[start].segment) continue;
      if (i - start > 1) viewer.entities.add({ polyline: { positions: positions.slice(start, i), width: 4,
        arcType: ArcType.NONE, material: Color.fromCssColorString('#64e6d6') } });
      start = i;
    }
    this.marker = new ConstantPositionProperty(positions[0]);
    viewer.entities.add({ position: this.marker, point: { color: Color.fromCssColorString('#ffbe46'), pixelSize: 14,
      outlineColor: Color.fromCssColorString('#172832'), outlineWidth: 3 } });
    const bounds = Rectangle.fromCartesianArray(positions), center = Rectangle.center(bounds);
    const margin = CesiumMath.toRadians(bounds.width || bounds.height ? 0.00004 : 0.00035);
    const width = Math.min(Math.PI, Math.max(margin / Math.max(0.1, Math.cos(center.latitude)), bounds.width * 0.7));
    const height = Math.min(Math.PI / 2, Math.max(margin, bounds.height * 0.7));
    viewer.camera.setView({ destination: new Rectangle(CesiumMath.negativePiToPi(center.longitude - width),
      Math.max(-Math.PI / 2, center.latitude - height), CesiumMath.negativePiToPi(center.longitude + width),
      Math.min(Math.PI / 2, center.latitude + height)) });
  }
  private showFrame(index: number) {
    const frame = this.frames[index], previous = this.frames[this.index]; if (!frame || !this.viewer) return;
    this.index = index; this.field<HTMLInputElement>('seek').value = String(index);
    this.field('time').textContent = formatTime(frame.time);
    this.field('index').textContent = `${index + 1} / ${this.frames.length}`;
    this.field('detail').textContent = `${frame.position.longitude.toFixed(7)}°, ${frame.position.latitude.toFixed(7)}° · ${frame.detail}`;
    this.field<HTMLButtonElement>('prev').disabled = !index; this.field<HTMLButtonElement>('next').disabled = index === this.frames.length - 1;
    this.field<HTMLButtonElement>('play').disabled = this.frames.length < 2;
    if (this.marker) this.marker.setValue(coordinates(frame));
    if (this.models && frame.pose) {
      const state = frame.pose, viewer = this.viewer;
      const p = state.parameters, height = p.overall_height_m ?? p.total_height_m ?? 4;
      const extent = Math.max(2, height, p.boom_length_m ?? 0, p.outrigger_lateral_m ?? 0);
      const stationChanged = !previous || previous.position.longitude !== frame.position.longitude || previous.position.latitude !== frame.position.latitude
        || previous.position.height !== frame.position.height;
      if (index === 0 || stationChanged || previous.pose?.assetId !== state.assetId) {
        const center = Cartesian3.fromDegrees(frame.position.longitude, frame.position.latitude, frame.position.height + height / 2);
        viewer.camera.viewBoundingSphere(new BoundingSphere(center, extent), new HeadingPitchRange(-0.7, -0.40, extent * 3.2));
        viewer.camera.lookAtTransform(Matrix4.IDENTITY);
      }
      void this.models.preview('replay', state, frame.asset).catch(error => {
        if (!this.closed && frame === this.frames[this.index]) { this.pause(); this.find('.field-replay-status').textContent = '姿态模型未载入。' + String(error); }
      });
    }
    this.viewer.scene.requestRender();
  }
  private seek(index: number) { this.pause(); this.elapsed = 0; this.showFrame(index); }
  private pause() {
    if (this.playing) this.elapsed += (performance.now() - this.started) * this.speed;
    this.playing = false; clearTimeout(this.timer); this.field('play').textContent = '播放';
  }
  private schedule() {
    const current = this.frames[this.index], next = this.frames[this.index + 1];
    if (!next) { this.pause(); this.elapsed = 0; return; }
    const interval = current.segment === next.segment ? next.time - current.time : 0;
    this.started = performance.now();
    const remaining = Math.max(0, (interval - this.elapsed) / this.speed);
    this.timer = setTimeout(() => {
      if (remaining > 2_147_000_000) { this.elapsed += (performance.now() - this.started) * this.speed; this.schedule(); return; }
      this.elapsed = 0; this.showFrame(this.index + 1); this.schedule();
    }, Math.min(remaining, 2_147_000_000));
  }
  private destroyViewer() {
    this.marker = undefined; this.models?.destroy(); this.models = undefined;
    this.viewer?.destroy(); this.viewer = undefined;
  }
  close() {
    if (this.closed) return;
    this.closed = true; this.pause(); this.query?.abort(); this.events.abort(); this.destroyViewer();
    this.dialog.close(); this.dialog.remove(); this.frames = []; this.options.onClose?.();
  }
}
