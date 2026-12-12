import {
  BoundingSphere,
  Cartesian3,
  Cartographic,
  Cesium3DTileset,
  HeadingPitchRoll,
  Math as CesiumMath,
  Matrix4,
  Quaternion,
  Transforms,
  type Viewer,
} from 'cesium';
import { beginPickPlacement } from '../modelPlacement';
import { PhotogrammetryEditor } from '../photogrammetryEditor';
import { validatePhotogrammetryTransform } from '../photogrammetryTransform';
import {
  GAUSSIAN_SPLAT_LIMITS,
  type GaussianSplatListResponse,
  type GaussianSplatPlacementMode,
  type GaussianSplatRecord,
  type GaussianSplatTransform,
  type GaussianSplatUpAxis,
} from './types';
import './panel.css';

export type GaussianSplatDisplayItem = {
  id: string;
  name: string;
  detail: string;
  visible: boolean;
  available: boolean;
};

export type GaussianSplatsControllerOptions = {
  viewer: Viewer;
  root: HTMLElement;
  canAccess?: () => boolean;
  beginInteractionSession?: () => () => void;
  acquirePoseEditor?: () => () => void;
  onChanged?: () => void;
  onVisibilityChange?: (id: string, visible: boolean) => void;
  toast: (message: string, error?: boolean) => void;
};

const API_BASE = '/__gaussian-splats';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      'X-Cesium-Library': '1',
      ...init.headers,
    },
  });
  const body = await response.json().catch(() => ({ ok: false, error: `高斯泼溅服务返回异常（HTTP ${response.status}）` }));
  if (!response.ok || body?.ok === false || body?.error) {
    throw new Error(body?.error || `请求失败（HTTP ${response.status}）`);
  }
  return body as T;
}

export function computeGaussianSplatModelMatrix(
  record: Pick<GaussianSplatRecord, 'placementMode' | 'transform' | 'stats'>,
  tileset: Cesium3DTileset,
): Matrix4 {
  const t = record.transform;
  const hpr = new HeadingPitchRoll(
    CesiumMath.toRadians(t.heading),
    CesiumMath.toRadians(t.pitch),
    CesiumMath.toRadians(t.roll),
  );
  const rotation = Quaternion.fromHeadingPitchRoll(hpr);
  const scale = Math.max(0.0001, t.scale || 1);
  const scaleVec = new Cartesian3(scale, scale, scale);

  // Already-georeferenced tilesets (with ECEF root.transform) must NEVER be multiplied by an ENU matrix again.
  if (record.stats.georeferenced) {
    const isZero =
      t.east === 0 && t.north === 0 && t.up === 0 &&
      t.heading === 0 && t.pitch === 0 && t.roll === 0 &&
      Math.abs(scale - 1) < 1e-6;
    if (isZero) return Matrix4.clone(Matrix4.IDENTITY);
    const center = tileset.boundingSphere?.center;
    if (!center || Cartesian3.magnitude(center) < 1) return Matrix4.clone(Matrix4.IDENTITY);
    const enu = Transforms.eastNorthUpToFixedFrame(center);
    const invEnu = Matrix4.inverseTransformation(enu, new Matrix4());
    const delta = Matrix4.fromTranslationQuaternionRotationScale(
      new Cartesian3(t.east, t.north, t.up),
      rotation,
      scaleVec,
    );
    const temp = Matrix4.multiply(enu, delta, new Matrix4());
    return Matrix4.multiply(temp, invEnu, new Matrix4());
  }

  const anchor = Cartesian3.fromDegrees(t.longitude, t.latitude, t.height);
  const enu = Transforms.eastNorthUpToFixedFrame(anchor);
  const localTransform = Matrix4.fromTranslationQuaternionRotationScale(
    new Cartesian3(t.east, t.north, t.up),
    rotation,
    scaleVec,
  );
  // Prefer robust percentile bottom-center anchorOrigin so rare underground/sky outlier floaters
  // do not lift the actual scene ground hundreds of meters off the surface.
  let offsetX = 0;
  let offsetY = 0;
  let offsetZ = 0;
  const origin = record.stats.anchorOrigin;
  const bounds = record.stats.coreBounds ?? record.stats.localBounds;
  if (origin && origin.length === 3) {
    offsetX = -origin[0];
    offsetY = -origin[1];
    offsetZ = -origin[2];
  } else if (bounds && bounds.length === 6) {
    offsetX = -(bounds[0] + bounds[3]) * 0.5;
    offsetY = -(bounds[1] + bounds[4]) * 0.5;
    offsetZ = -bounds[2];
  }
  const recenter = Matrix4.fromTranslation(new Cartesian3(offsetX, offsetY, offsetZ));
  const enuLocal = Matrix4.multiply(enu, localTransform, new Matrix4());
  return Matrix4.multiply(enuLocal, recenter, new Matrix4());
}

function computeCoreBoundingSphere(record: GaussianSplatRecord, tileset: Cesium3DTileset): BoundingSphere {
  const core = record.stats.coreBounds;
  if (!core || core.length !== 6) return tileset.boundingSphere;
  const cx = (core[0] + core[3]) * 0.5;
  const cy = (core[1] + core[4]) * 0.5;
  const cz = (core[2] + core[5]) * 0.5;
  const radius = Math.max(5, Math.hypot(core[3] - core[0], core[4] - core[1], core[5] - core[2]) * 0.5);
  const rootTransform = (tileset.root as unknown as { computedTransform?: Matrix4 })?.computedTransform ?? tileset.modelMatrix;
  // Force Cesium to update root.computedTransform from current modelMatrix first.
  void tileset.boundingSphere;
  const activeTransform = (tileset.root as unknown as { computedTransform?: Matrix4 })?.computedTransform ?? rootTransform ?? Matrix4.IDENTITY;
  const worldCenter = Matrix4.multiplyByPoint(activeTransform, new Cartesian3(cx, cy, cz), new Cartesian3());
  const scale = Math.max(0.0001, record.transform.scale || 1);
  return new BoundingSphere(worldCenter, radius * scale);
}

function formatRecordDetail(record: GaussianSplatRecord): string {
  const parts: string[] = [];
  if (record.stats.totalPoints > 0) {
    parts.push(`${(record.stats.totalPoints / 10_000).toFixed(1)} 万点`);
  }
  if (record.stats.tileCount > 0) {
    parts.push(`${record.stats.tileCount} 瓦片`);
  }
  if (record.stats.sourceFormat !== 'tileset') {
    parts.push(`SH ${record.stats.outputShDegree}阶`);
    if (record.stats.estimatedMaxTileWasmMB > 0) {
      parts.push(`单块约 ${record.stats.estimatedMaxTileWasmMB} MB`);
    }
  } else {
    parts.push(record.sourceKind === 'remote-tileset' ? '网络 3D Tiles' : '本地 3D Tiles');
  }
  return parts.join(' · ') || '3D 高斯泼溅';
}

export class GaussianSplatsController {
  private readonly viewer: Viewer;
  private readonly root: HTMLElement;
  private readonly options: GaussianSplatsControllerOptions;
  private readonly events = new AbortController();
  private readonly records = new Map<string, GaussianSplatRecord>();
  private readonly tilesets = new Map<string, Cesium3DTileset>();
  private readonly visibilityOverrides = new Map<string, boolean>();
  private readonly poseEditorHost: HTMLElement;
  private readonly poseEditor: PhotogrammetryEditor;
  private selectedFile: File | null = null;
  private busy = false;
  private picking: AbortController | null = null;
  private pickRelease: (() => void) | null = null;
  private disposed = false;
  private initialized = false;
  private statusText = '支持 3DGS GLB（自动安全切片防 WASM 溢出）、SPZ、PLY、SPLAT 与 3D Tiles。';

  constructor(options: GaussianSplatsControllerOptions) {
    this.viewer = options.viewer;
    this.root = options.root;
    this.options = options;
    this.poseEditorHost = document.createElement('div');
    document.body.append(this.poseEditorHost);
    this.poseEditor = new PhotogrammetryEditor(this.viewer, this.poseEditorHost, {
      isValid: (id, tileset) => {
        if (this.disposed || (this.options.canAccess && !this.options.canAccess())) return false;
        const current = this.tilesets.get(id);
        return this.records.has(id) && current === tileset && !tileset.isDestroyed() && tileset.show;
      },
      acquire: () => {
        const release = this.options.acquirePoseEditor?.() ?? this.options.beginInteractionSession?.() ?? (() => undefined);
        return () => {
          try { release(); }
          finally { if (!this.disposed) this.renderList(); }
        };
      },
      save: async (id, state, matrix) => {
        const savedMatrix = Matrix4.toArray(matrix);
        const validated = validatePhotogrammetryTransform(state, Matrix4.fromArray(savedMatrix));
        const res = await apiRequest<{ ok: true; record: GaussianSplatRecord }>(`/records/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            matrix: savedMatrix,
            photogrammetryEditor: validated,
          }),
        });
        this.records.set(id, res.record);
      },
      onCommitted: id => {
        this.renderList();
        this.options.onChanged?.();
        const saved = this.records.get(id);
        if (saved) this.setStatus(`位置已保存：${saved.name}`);
        this.viewer.scene.requestRender();
      },
      notify: (message, error) => this.options.toast(message, error),
    });
    this.customizePoseEditorCopy();
    this.renderShell();
    this.bindEvents();
  }

  private customizePoseEditorCopy(): void {
    const panel = this.poseEditorHost.querySelector<HTMLElement>('.photogrammetry-editor');
    if (!panel) return;
    panel.setAttribute('aria-label', '高斯泼溅位置调整');
    const heading = panel.querySelector<HTMLElement>('header strong');
    if (heading) heading.textContent = '高斯泼溅位置调整';
    const notes = panel.querySelectorAll<HTMLElement>('.photo-editor-note');
    const lastNote = notes[notes.length - 1];
    if (lastNote) {
      lastNote.textContent = '原始位置指首次位置编辑前的位置。恢复原位也需确认保存；未确认保存前取消将恢复打开面板时的位置。';
    }
  }

  get isBusy(): boolean {
    return this.busy || this.picking !== null || this.poseEditor.busy;
  }

  get isPoseEditorOpen(): boolean {
    return this.poseEditor.isOpen;
  }

  cancelPoseEditor(): boolean {
    return this.poseEditor.cancel();
  }

  canLeave(): boolean {
    if (this.poseEditor.busy) {
      this.options.toast('高斯泼溅位置正在保存，请完成后再切换。', true);
      return false;
    }
    if (this.busy) {
      this.options.toast('高斯泼溅正在切片或加载，请等待当前任务完成。', true);
      return false;
    }
    return true;
  }

  leave(): void {
    this.cancelPick();
    this.poseEditor.cancel();
  }

  async open(): Promise<void> {
    if (this.disposed) return;
    if (!this.initialized) {
      await this.synchronize();
    } else {
      this.renderList();
    }
  }

  async synchronize(): Promise<void> {
    if (this.disposed) return;
    if (this.options.canAccess && !this.options.canAccess()) {
      this.hideAllRuntime();
      this.initialized = false;
      this.renderList();
      return;
    }
    try {
      const response = await apiRequest<GaussianSplatListResponse>('/records', { method: 'GET' });
      if (this.disposed) return;
      this.initialized = true;
      const incomingIds = new Set(response.records.map(r => r.id));
      for (const id of [...this.records.keys()]) {
        if (!incomingIds.has(id)) {
          if (this.poseEditor.activeId === id) this.poseEditor.cancel();
          this.removeRuntimeTileset(id);
          this.records.delete(id);
          this.visibilityOverrides.delete(id);
        }
      }
      for (const record of response.records) {
        const existed = this.records.has(record.id);
        this.records.set(record.id, record);
        if (!existed && !this.tilesets.has(record.id)) {
          void this.mountRuntimeTileset(record, false);
        } else {
          const tileset = this.tilesets.get(record.id);
          if (tileset && !tileset.isDestroyed()) {
            this.applyRecordToTileset(record, tileset);
          }
        }
      }
      this.renderList();
      this.options.onChanged?.();
    } catch (error) {
      this.setStatus(`读取高斯泼溅列表失败：${errorMessage(error)}`, true);
    }
  }

  getDisplayItems(): GaussianSplatDisplayItem[] {
    if (this.options.canAccess && !this.options.canAccess()) return [];
    return [...this.records.values()].map(record => ({
      id: record.id,
      name: record.name,
      detail: formatRecordDetail(record),
      visible: this.visibilityOverrides.get(record.id) ?? record.visible,
      available: this.tilesets.has(record.id),
    }));
  }

  setRecordVisible(id: string, visible: boolean): void {
    const record = this.records.get(id);
    if (!record) return;
    if (!visible && this.poseEditor.activeId === id && !this.poseEditor.cancel()) {
      this.options.toast('高斯泼溅位置正在保存，请完成后再隐藏。', true);
      return;
    }
    this.visibilityOverrides.set(id, visible);
    const tileset = this.tilesets.get(id);
    if (tileset && !tileset.isDestroyed()) {
      const allowed = !this.options.canAccess || this.options.canAccess();
      tileset.show = allowed && visible;
      this.viewer.scene.requestRender();
    }
    this.poseEditor.refreshValidity();
    this.renderList();
  }

  async toggleRecordVisible(id: string): Promise<void> {
    const record = this.records.get(id);
    if (!record) return;
    const nextVisible = !(this.visibilityOverrides.get(id) ?? record.visible);
    this.setRecordVisible(id, nextVisible);
    this.options.onVisibilityChange?.(id, nextVisible);
    try {
      const res = await apiRequest<{ ok: true; record: GaussianSplatRecord }>(`/records/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: nextVisible }),
      });
      this.records.set(id, res.record);
      this.renderList();
    } catch (error) {
      this.options.toast(`保存显示状态失败：${errorMessage(error)}`, true);
    }
  }

  locateRecord(id: string): void {
    const record = this.records.get(id);
    const tileset = this.tilesets.get(id);
    if (!record || !tileset || tileset.isDestroyed()) {
      this.options.toast('该高斯泼溅尚未加载完成，请稍候', true);
      return;
    }
    if (!tileset.show) this.setRecordVisible(id, true);
    const sphere = computeCoreBoundingSphere(record, tileset);
    this.viewer.camera.flyToBoundingSphere(sphere, { duration: 1.2 });
  }

  editRecord(id: string): void {
    const record = this.records.get(id);
    const tileset = this.tilesets.get(id);
    if (!record || !tileset || tileset.isDestroyed()) {
      this.options.toast('该高斯泼溅尚未加载完成，请稍候。', true);
      return;
    }
    if (!tileset.show) {
      this.options.toast('请先显示高斯泼溅模型，再调整位置。', true);
      return;
    }
    if (this.busy || this.picking || this.poseEditor.busy) {
      this.options.toast('请先完成当前操作。', true);
      return;
    }
    if (this.poseEditor.activeId === id) {
      this.poseEditor.cancel();
      this.renderList();
      return;
    }
    // Ensure tileset.boundingSphere is evaluated with the current modelMatrix before opening the editor.
    void tileset.boundingSphere;
    this.poseEditor.open({
      id: record.id,
      name: record.name,
      tileset,
      saved: record.photogrammetryEditor,
    });
    this.renderList();
  }

  async removeRecord(id: string): Promise<boolean> {
    if (this.poseEditor.activeId === id && this.poseEditor.busy) {
      this.options.toast('高斯泼溅位置正在保存，请完成后再删除。', true);
      return false;
    }
    const record = this.records.get(id);
    if (!record) return false;
    const hint = record.sourceKind === 'upload'
      ? `确定删除高斯泼溅“${record.name}”？将同时清理平台切片副本，电脑原文件不受影响。`
      : `确定移除高斯泼溅“${record.name}”？仅删除平台记录，本地原目录不受影响。`;
    if (!window.confirm(hint)) return false;
    try {
      if (this.poseEditor.activeId === id) this.poseEditor.cancel();
      await apiRequest<{ ok: true }>(`/records/${encodeURIComponent(id)}`, { method: 'DELETE' });
      this.removeRuntimeTileset(id);
      this.records.delete(id);
      this.visibilityOverrides.delete(id);
      this.renderList();
      this.options.onChanged?.();
      this.options.toast(`已移除高斯泼溅：${record.name}`);
      return true;
    } catch (error) {
      this.options.toast(`删除失败：${errorMessage(error)}`, true);
      return false;
    }
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPick();
    this.poseEditor.dispose();
    this.poseEditorHost.remove();
    this.events.abort();
    for (const id of [...this.tilesets.keys()]) {
      this.removeRuntimeTileset(id);
    }
    this.records.clear();
    this.visibilityOverrides.clear();
  }

  private hideAllRuntime(): void {
    this.poseEditor.cancel();
    for (const tileset of this.tilesets.values()) {
      if (!tileset.isDestroyed()) tileset.show = false;
    }
    this.viewer.scene.requestRender();
  }

  private removeRuntimeTileset(id: string): void {
    const tileset = this.tilesets.get(id);
    this.tilesets.delete(id);
    if (!tileset) return;
    try {
      if (!this.viewer.isDestroyed()) this.viewer.scene.primitives.remove(tileset);
      if (!tileset.isDestroyed()) tileset.destroy();
    } catch {
      // Ignore already destroyed primitive.
    }
  }

  private applyRecordToTileset(record: GaussianSplatRecord, tileset: Cesium3DTileset): void {
    if (tileset.isDestroyed()) return;
    // Never overwrite the live preview matrix while PhotogrammetryEditor owns this tileset.
    if (this.poseEditor.activeId !== record.id) {
      if (Array.isArray(record.matrix) && record.matrix.length === 16 && record.matrix.every(Number.isFinite)) {
        tileset.modelMatrix = Matrix4.fromArray(record.matrix);
      } else {
        tileset.modelMatrix = computeGaussianSplatModelMatrix(record, tileset);
      }
    }
    tileset.maximumScreenSpaceError = record.maximumScreenSpaceError ?? GAUSSIAN_SPLAT_LIMITS.defaultSse;
    const visible = this.visibilityOverrides.get(record.id) ?? record.visible;
    const allowed = !this.options.canAccess || this.options.canAccess();
    tileset.show = allowed && visible;
    this.viewer.scene.requestRender();
  }

  private async mountRuntimeTileset(record: GaussianSplatRecord, flyTo: boolean): Promise<Cesium3DTileset> {
    this.removeRuntimeTileset(record.id);
    const tileset = await Cesium3DTileset.fromUrl(record.tilesetUrl, {
      maximumScreenSpaceError: record.maximumScreenSpaceError ?? GAUSSIAN_SPLAT_LIMITS.defaultSse,
      skipLevelOfDetail: false,
      dynamicScreenSpaceError: false,
      cacheBytes: 512 * 1024 * 1024,
      maximumCacheOverflowBytes: 256 * 1024 * 1024,
    });
    if (this.disposed || !this.records.has(record.id)) {
      if (!tileset.isDestroyed()) tileset.destroy();
      return tileset;
    }
    this.viewer.scene.primitives.add(tileset);
    this.tilesets.set(record.id, tileset);
    this.applyRecordToTileset(record, tileset);
    this.renderList();
    this.options.onChanged?.();
    if (flyTo) {
      const sphere = computeCoreBoundingSphere(record, tileset);
      this.viewer.camera.flyToBoundingSphere(sphere, { duration: 1.2 });
    }
    return tileset;
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="gs-panel">
        <details class="gs-card" open>
          <summary>导入高斯泼溅文件（自动安全切片）</summary>
          <div class="gs-dropzone" data-gs="dropzone">
            <input type="file" data-gs="file" accept=".glb,.spz,.ply,.splat" hidden />
            <strong>选择或拖入 3DGS 文件</strong>
            <small>支持 3DGS .glb · .spz · .ply · .splat（超大单文件自动分块，避免 WASM 内存溢出）</small>
          </div>
          <div class="gs-grid">
            <label>球谐阶数 (SH)
              <select data-gs="shDegree">
                <option value="auto" selected>保留原阶数（自动分块）</option>
                <option value="2">2 阶（均衡省显存）</option>
                <option value="1">1 阶（流畅推荐）</option>
                <option value="0">0 阶（仅基础色/最快）</option>
              </select>
            </label>
            <label>坐标朝向
              <select data-gs="upAxis">
                <option value="source" selected>保持源文件朝向</option>
                <option value="z-up">Z 轴朝上</option>
                <option value="y-up">Y 轴朝上</option>
                <option value="y-down">Y 轴朝下（OpenCV/PLY）</option>
              </select>
            </label>
          </div>
          <label>初始放置方式
            <select data-gs="placement">
              <option value="mapPick" selected>在场景中点选放置位置（推荐）</option>
              <option value="customGeo">自定义经纬度与高程</option>
              <option value="native">保留原始地理坐标（已地理配准）</option>
            </select>
          </label>
          <div class="gs-grid hidden" data-gs="customGeoFields">
            <label>经度（°）<input type="number" step="any" data-gs="lon" value="120.9000" /></label>
            <label>纬度（°）<input type="number" step="any" data-gs="lat" value="30.8000" /></label>
            <label>高程（m）<input type="number" step="any" data-gs="height" value="0" /></label>
            <label>缩放比例<input type="number" step="any" min="0.0001" data-gs="scale" value="1" /></label>
          </div>
          <div class="gs-actions">
            <button type="button" class="primary" data-gs="uploadBtn">切片并加载高斯泼溅</button>
          </div>
        </details>

        <details class="gs-card">
          <summary>本机路径 / 网络 3D Tiles</summary>
          <label>本机 3DGS 文件或 tileset.json 目录路径
            <input type="text" data-gs="localPath" placeholder="例如 D:\\3DGS\\tileset目录 或 D:\\3DGS\\0.glb" />
          </label>
          <p class="gs-status">提示：若 0.glb 同目录有配套 tileset.json，用本机路径导入可自动保留原始测绘地理坐标并自动安全切片。</p>
          <div class="gs-actions">
            <button type="button" class="secondary" data-gs="localBtn">直接读取本机路径并加载</button>
          </div>
          <label>网络 3DGS tileset.json 地址
            <input type="url" data-gs="remoteUrl" placeholder="https://example.com/splats/tileset.json" />
          </label>
          <div class="gs-actions">
            <button type="button" class="secondary" data-gs="remoteBtn">加载网络高斯泼溅</button>
          </div>
        </details>

        <p class="gs-status" data-gs="status" role="status" aria-live="polite">${this.statusText}</p>

        <details class="gs-card" open>
          <summary>已加载高斯泼溅 <span class="gs-badge" data-gs="count">0</span></summary>
          <div class="gs-list" data-gs="list"></div>
        </details>
      </div>
    `;
  }

  private q<T extends HTMLElement>(role: string): T {
    return this.root.querySelector<T>(`[data-gs="${role}"]`)!;
  }

  private setStatus(message: string, error = false): void {
    this.statusText = message;
    const node = this.q<HTMLElement>('status');
    node.textContent = message;
    node.classList.toggle('is-error', error);
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    for (const role of ['uploadBtn', 'localBtn', 'remoteBtn']) {
      const btn = this.q<HTMLButtonElement>(role);
      if (btn) btn.disabled = busy;
    }
  }

  private bindEvents(): void {
    const signal = this.events.signal;
    const dropzone = this.q<HTMLElement>('dropzone');
    const fileInput = this.q<HTMLInputElement>('file');
    const placement = this.q<HTMLSelectElement>('placement');

    const assignFile = (file: File) => {
      this.selectedFile = file;
      dropzone.classList.add('selected');
      dropzone.querySelector('strong')!.textContent = file.name;
      dropzone.querySelector('small')!.textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · 已选择，点击下方按钮自动安全切片并加载`;
      this.setStatus(`已选择 ${file.name}（${(file.size / 1024 / 1024).toFixed(1)} MB）`);
    };

    dropzone.addEventListener('click', () => { if (!this.busy) fileInput.click(); }, { signal });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) assignFile(file);
      fileInput.value = '';
    }, { signal });
    for (const evt of ['dragenter', 'dragover']) {
      dropzone.addEventListener(evt, e => { e.preventDefault(); dropzone.classList.add('dragging'); }, { signal });
    }
    for (const evt of ['dragleave', 'drop']) {
      dropzone.addEventListener(evt, e => { e.preventDefault(); dropzone.classList.remove('dragging'); }, { signal });
    }
    dropzone.addEventListener('drop', e => {
      const file = (e as DragEvent).dataTransfer?.files?.[0];
      if (file && !this.busy) assignFile(file);
    }, { signal });

    placement.addEventListener('change', () => {
      this.q<HTMLElement>('customGeoFields').classList.toggle('hidden', placement.value !== 'customGeo');
    }, { signal });

    this.q<HTMLButtonElement>('uploadBtn').addEventListener('click', () => { void this.handleUploadImport(); }, { signal });
    this.q<HTMLButtonElement>('localBtn').addEventListener('click', () => { void this.handleLocalImport(); }, { signal });
    this.q<HTMLButtonElement>('remoteBtn').addEventListener('click', () => { void this.handleRemoteImport(); }, { signal });
  }

  private async pickGroundAnchor(): Promise<{ longitude: number; latitude: number; height: number }> {
    this.cancelPick();
    const controller = new AbortController();
    this.picking = controller;
    let release: (() => void) | null = null;
    const banner = document.createElement('div');
    banner.className = 'gs-pick-banner';
    banner.setAttribute('role', 'status');
    banner.innerHTML = '<span>请在三维场景中点击高斯泼溅的放置位置（可先平移缩放地图），按 Esc 取消。</span><button type="button">取消选点</button>';
    banner.querySelector('button')!.addEventListener('click', () => controller.abort());
    document.body.append(banner);
    try {
      release = this.options.beginInteractionSession?.() ?? null;
      this.pickRelease = release;
      this.setStatus('请在三维场景中点击高斯泼溅的放置位置（可缩放旋转视图，按 Esc 取消）…');
      const cartesian = await beginPickPlacement(this.viewer, {
        signal: controller.signal,
        onInvalidPick: () => this.setStatus('未选中有效地面/模型位置，请重新点击；Esc 取消。', true),
      });
      const carto = Cartographic.fromCartesian(cartesian);
      return {
        longitude: CesiumMath.toDegrees(carto.longitude),
        latitude: CesiumMath.toDegrees(carto.latitude),
        height: Number.isFinite(carto.height) ? carto.height : 0,
      };
    } finally {
      banner.remove();
      if (this.picking === controller) this.picking = null;
      if (this.pickRelease === release) this.pickRelease = null;
      try { release?.(); } catch { /* Ignore restore failure */ }
    }
  }

  private cancelPick(): void {
    if (this.picking) {
      this.picking.abort();
      this.picking = null;
    }
    if (this.pickRelease) {
      const release = this.pickRelease;
      this.pickRelease = null;
      try { release(); } catch { /* Ignore restore failure */ }
    }
  }

  private async finalizePlacementAndMount(record: GaussianSplatRecord): Promise<void> {
    const requestedPlacement = this.q<HTMLSelectElement>('placement').value as GaussianSplatPlacementMode;
    let finalRecord = record;
    // If the dataset already carries authoritative ECEF georeferencing (e.g. from tileset.json),
    // always honor its native geographic position instead of prompting for manual placement.
    const effectivePlacement: GaussianSplatPlacementMode = record.stats.georeferenced
      ? 'native'
      : requestedPlacement;

    if (effectivePlacement === 'mapPick') {
      try {
        const anchor = await this.pickGroundAnchor();
        const nextTransform: GaussianSplatTransform = {
          ...record.transform,
          longitude: anchor.longitude,
          latitude: anchor.latitude,
          height: anchor.height,
        };
        const patched = await apiRequest<{ ok: true; record: GaussianSplatRecord }>(`/records/${encodeURIComponent(record.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ placementMode: 'mapPick', transform: nextTransform }),
        });
        finalRecord = patched.record;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          this.setStatus('已取消地图选点，将使用默认坐标加载（可在下方“调整位置”中随时重选）。');
        } else {
          throw error;
        }
      }
    } else if (effectivePlacement === 'customGeo') {
      const lon = Number(this.q<HTMLInputElement>('lon').value);
      const lat = Number(this.q<HTMLInputElement>('lat').value);
      const height = Number(this.q<HTMLInputElement>('height').value);
      const scale = Number(this.q<HTMLInputElement>('scale').value) || 1;
      if (![lon, lat, height, scale].every(Number.isFinite) || scale <= 0) {
        throw new Error('自定义经纬度、高程或比例无效');
      }
      const nextTransform: GaussianSplatTransform = {
        ...record.transform,
        longitude: lon,
        latitude: lat,
        height,
        scale,
      };
      const patched = await apiRequest<{ ok: true; record: GaussianSplatRecord }>(`/records/${encodeURIComponent(record.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ placementMode: 'customGeo', transform: nextTransform }),
      });
      finalRecord = patched.record;
    }

    this.records.set(finalRecord.id, finalRecord);
    this.setStatus(`正在加载 3D Tiles 高斯泼溅（${finalRecord.stats.tileCount || 1} 个瓦片）…`);
    await this.mountRuntimeTileset(finalRecord, true);
    const detail = formatRecordDetail(finalRecord);
    this.setStatus(`已加载：${finalRecord.name}（${detail}）。需要微调位置时，请点击“调整位置”。`);
    this.options.toast(`高斯泼溅已加载：${finalRecord.name}`);
  }

  private async handleUploadImport(): Promise<void> {
    if (this.busy) return;
    if (!this.selectedFile) {
      this.options.toast('请先选择 3DGS .glb、.spz、.ply 或 .splat 文件', true);
      return;
    }
    const file = this.selectedFile;
    const shDegree = this.q<HTMLSelectElement>('shDegree').value;
    const upAxis = this.q<HTMLSelectElement>('upAxis').value as GaussianSplatUpAxis;

    this.setBusy(true);
    try {
      this.setStatus(`正在上传并后台空间切片 ${file.name}（超大模型需数秒，请勿关闭页面）…`);
      const result = await apiRequest<{ ok: true; record: GaussianSplatRecord }>(
        `/import?name=${encodeURIComponent(file.name)}&shDegree=${encodeURIComponent(shDegree)}&upAxis=${encodeURIComponent(upAxis)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        },
      );
      await this.finalizePlacementAndMount(result.record);
    } catch (error) {
      const msg = errorMessage(error);
      this.setStatus(`导入失败：${msg}`, true);
      this.options.toast(`高斯泼溅导入失败：${msg}`, true);
    } finally {
      this.setBusy(false);
    }
  }

  private async handleLocalImport(): Promise<void> {
    if (this.busy) return;
    const path = this.q<HTMLInputElement>('localPath').value.trim();
    if (!path) {
      this.options.toast('请填写本机 3DGS 文件或 tileset.json 目录的完整路径', true);
      return;
    }
    const shDegree = this.q<HTMLSelectElement>('shDegree').value;
    const upAxis = this.q<HTMLSelectElement>('upAxis').value as GaussianSplatUpAxis;

    this.setBusy(true);
    try {
      this.setStatus('正在本机读取并处理高斯泼溅数据…');
      const result = await apiRequest<{ ok: true; record: GaussianSplatRecord; warning?: string }>('/import-local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, shDegree, upAxis }),
      });
      if (result.warning) this.options.toast(result.warning);
      await this.finalizePlacementAndMount(result.record);
    } catch (error) {
      const msg = errorMessage(error);
      this.setStatus(`本机读取失败：${msg}`, true);
      this.options.toast(`加载失败：${msg}`, true);
    } finally {
      this.setBusy(false);
    }
  }

  private async handleRemoteImport(): Promise<void> {
    if (this.busy) return;
    const url = this.q<HTMLInputElement>('remoteUrl').value.trim();
    if (!url) {
      this.options.toast('请填写网络 3DGS tileset.json 地址', true);
      return;
    }
    this.setBusy(true);
    try {
      this.setStatus('正在连接网络高斯泼溅 3D Tiles…');
      const result = await apiRequest<{ ok: true; record: GaussianSplatRecord }>('/import-remote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      this.records.set(result.record.id, result.record);
      await this.mountRuntimeTileset(result.record, true);
      this.setStatus(`已加载网络高斯泼溅：${result.record.name}`);
      this.options.toast(`网络高斯泼溅已加载：${result.record.name}`);
    } catch (error) {
      const msg = errorMessage(error);
      this.setStatus(`网络加载失败：${msg}`, true);
      this.options.toast(`加载失败：${msg}`, true);
    } finally {
      this.setBusy(false);
    }
  }

  private renderList(): void {
    const list = this.q<HTMLElement>('list');
    const count = this.q<HTMLElement>('count');
    const items = [...this.records.values()];
    count.textContent = String(items.length);
    if (!items.length) {
      list.innerHTML = '<p class="gs-empty">尚未加载高斯泼溅模型。</p>';
      return;
    }
    list.replaceChildren();
    for (const record of items) {
      const visible = this.visibilityOverrides.get(record.id) ?? record.visible;
      const isEditing = this.poseEditor.activeId === record.id;
      const card = document.createElement('div');
      card.className = `gs-item${isEditing ? ' is-editing' : ''}`;
      card.dataset.gsRecordId = record.id;

      const head = document.createElement('div');
      head.className = 'gs-item-head';
      const title = document.createElement('span');
      title.className = 'gs-item-title';
      title.textContent = record.name;
      title.title = record.name;
      head.append(title);

      const meta = document.createElement('div');
      meta.className = 'gs-item-meta';
      meta.textContent = formatRecordDetail(record);

      const buttons = document.createElement('div');
      buttons.className = 'gs-item-buttons';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.textContent = visible ? '隐藏' : '显示';
      toggleBtn.addEventListener('click', () => { void this.toggleRecordVisible(record.id); });

      const locateBtn = document.createElement('button');
      locateBtn.type = 'button';
      locateBtn.textContent = '定位';
      locateBtn.addEventListener('click', () => this.locateRecord(record.id));

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.textContent = '调整位置';
      editBtn.disabled = !visible || !this.tilesets.has(record.id);
      editBtn.addEventListener('click', () => this.editRecord(record.id));

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.textContent = '删除';
      removeBtn.addEventListener('click', () => { void this.removeRecord(record.id); });

      buttons.append(toggleBtn, locateBtn, editBtn, removeBtn);
      card.append(head, meta, buttons);
      list.append(card);
    }
  }
}
