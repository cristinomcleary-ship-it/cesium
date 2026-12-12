import {
  BoundingSphere,
  Cartesian3,
  Cartographic,
  Cesium3DTileset,
  HeadingPitchRoll,
  Math as CesiumMath,
  Matrix4,
  Quaternion,
  Resource,
  Transforms,
  type Viewer,
} from 'cesium';
import { beginPickPlacement } from '../modelPlacement';
import { PhotogrammetryEditor } from '../photogrammetryEditor';
import { validatePhotogrammetryTransform } from '../photogrammetryTransform';
import { readCcFolder } from './ccPlacement';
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
  canEdit: boolean;
  loading: boolean;
};

type SplatContext = { projectId: string; actorId: string; canEdit: boolean; canImportLocal: boolean };
type LoadTask = { record: GaussianSplatRecord; signal: AbortSignal; started: boolean; cancel?: () => void; promise: Promise<boolean>; finish: (success: boolean) => void };
type Card = { row: HTMLElement; title: HTMLElement; meta: HTMLElement; toggle: HTMLButtonElement; locate: HTMLButtonElement;
  edit: HTMLButtonElement; remove: HTMLButtonElement; retry: HTMLButtonElement; signature?: string };
const MAX_LOADS = 2;
const CACHE_BYTES = 512 * 1024 * 1024;
const CACHE_OVERFLOW_BYTES = 256 * 1024 * 1024;
const revisionHeader = (record: GaussianSplatRecord) => ({ 'If-Match': '"' + record.updatedAt + '"' });

export type GaussianSplatsControllerOptions = {
  viewer: Viewer;
  root: HTMLElement;
  getContext: () => SplatContext | null;
  /** The desktop restores saved splats after the initial camera and model scene settle. */
  deferRestore?: boolean;
  /** Called after publication so the personal directory can bind this account before the first tile request. */
  getOverrides?: () => Record<string, boolean>;
  prepareRemoval?: (id: string) => (() => void) | undefined;
  reserveCamera?: () => () => boolean;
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
    if (response.status === 409) throw new Error(`${body?.error || '记录已在其他窗口更改'}。请保留当前参数，取消编辑后刷新列表再核对。`);
    if (response.status === 401 || response.status === 403) throw new DOMException(body?.error || '当前账号没有权限。', 'NotAllowedError');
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
  if (record.stats.georeferenced || record.stats.preserveNative) {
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
  if (record.stats.georeferenced && record.sourceKind !== 'remote-tileset') {
    parts.push(record.matrix ? '已配准 · 已调整' : '已按源坐标定位');
  }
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
  private ccMatrix?: number[];
  private busy = false;
  private picking: AbortController | null = null;
  private pickRelease: (() => void) | null = null;
  private disposed = false;
  private initialized = false;
  private restoreDeferred: boolean;
  private scope = new AbortController();
  private scopeKey = '';
  private refreshing?: Promise<void>;
  private mutations = 0;
  private importing?: AbortController;
  private readonly deleting = new Set<string>();
  private readonly failures = new Map<string, string>();
  private readonly cards = new Map<string, Card>();
  private readonly loads = new Map<string, LoadTask>();
  private running = 0;
  private refreshFrame?: number;
  private suspended = false;

  constructor(options: GaussianSplatsControllerOptions) {
    this.viewer = options.viewer;
    this.root = options.root;
    this.options = options;
    this.restoreDeferred = !!options.deferRestore;
    this.poseEditorHost = document.createElement('div');
    document.body.append(this.poseEditorHost);
    this.poseEditor = new PhotogrammetryEditor(this.viewer, this.poseEditorHost, {
      isValid: (id, tileset) => {
        if (!this.access()?.canEdit) return false;
        const current = this.tilesets.get(id);
        return this.records.has(id) && current === tileset && !tileset.isDestroyed() && tileset.show;
      },
      acquire: () => {
        const release = this.options.acquirePoseEditor?.() ?? this.options.beginInteractionSession?.() ?? (() => undefined);
        return () => {
          try { release(); }
          finally {
            if (!this.disposed) {
              this.applyVisibility(this.currentOverrides());
              this.renderList();
            }
          }
        };
      },
      save: async (id, state, matrix) => {
        const signal = this.scope.signal, record = this.records.get(id);
        if (!record || !this.access()?.canEdit || this.deleting.has(id)) throw new Error('账号权限或模型已变化，请重新选择。');
        const savedMatrix = Matrix4.toArray(matrix);
        const validated = validatePhotogrammetryTransform(state, Matrix4.fromArray(savedMatrix));
        const res = await this.request<{ ok: true; record: GaussianSplatRecord }>(`/records/${encodeURIComponent(id)}`, {
          method: 'PATCH', signal,
          headers: { 'Content-Type': 'application/json', ...revisionHeader(record) },
          body: JSON.stringify({
            matrix: savedMatrix,
            photogrammetryEditor: validated,
          }),
        });
        signal.throwIfAborted();
        if (!this.access()?.canEdit || this.records.get(id) !== record) throw new Error('项目或记录已变化，请刷新核对。');
        this.mutations++;
        this.records.set(id, res.record);
      },
      onCommitted: id => {
        this.applyVisibility(this.currentOverrides());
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
    this.syncContext();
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

  private request<T>(path: string, init: RequestInit): Promise<T> {
    const context = this.access();
    if (!context) return Promise.reject(new DOMException('项目或账号已变化。', 'AbortError'));
    const { signal } = this.scope;
    return apiRequest<T>(path, { ...init, headers: { ...init.headers, 'X-Cesium-Expected-Actor': encodeURIComponent(context.actorId) } })
      .catch(error => {
        // Another window may have invalidated this session before the next account refresh.
        if (!signal.aborted && error instanceof DOMException && error.name === 'NotAllowedError') {
          this.changeContext(null);
          this.setStatus(error.message, true);
          this.options.onChanged?.();
        }
        throw error;
      });
  }

  private access(): SplatContext | null {
    const context = this.options.getContext();
    return !this.disposed && context && this.scopeKey === JSON.stringify(context) ? context : null;
  }

  /** This must run synchronously on a session change, before the next scene frame. */
  syncContext(): void {
    if (this.disposed) return;
    this.changeContext(this.options.getContext());
  }

  private changeContext(context: SplatContext | null): void {
    const key = JSON.stringify(context);
    if (this.scopeKey === key) return;
    this.scopeKey = key;
    this.clearScope();
    this.scope = new AbortController();
    this.setFile(null);
    this.q<HTMLInputElement>('file').value = '';
    this.q<HTMLInputElement>('ccFolder').value = '';
    for (const field of ['localPath', 'remoteUrl', 'lon', 'lat', 'height', 'scale']) {
      const input = this.q<HTMLInputElement>(field); input.value = input.defaultValue;
    }
    for (const field of ['shDegree', 'upAxis', 'placement']) this.q<HTMLSelectElement>(field).selectedIndex = 0;
    this.q('customGeoFields').classList.add('hidden');
    this.setBusy(false);
    this.setStatus(!context ? '需要当前完整工程的模型查看权限。'
      : context.canEdit ? '可导入高斯模型，个人显隐仅影响当前账号。' : '当前账号可查看模型并设置个人显隐。');
    if (context && !this.restoreDeferred) void this.synchronize();
  }

  resumeRestore(): void {
    if (!this.restoreDeferred || this.disposed) return;
    this.restoreDeferred = false;
    if (this.access() && !this.initialized && !this.busy) void this.synchronize();
  }

  private clearScope(): void {
    this.scope.abort();
    this.importing?.abort(); this.importing = undefined;
    this.cancelPick();
    this.initialized = false; this.refreshing = undefined; this.mutations++;
    this.records.clear(); this.visibilityOverrides.clear();
    this.poseEditor.refreshValidity();
    for (const id of [...this.loads.keys()]) this.cancelLoad(id);
    for (const id of [...this.tilesets.keys()]) this.removeRuntimeTileset(id);
    this.deleting.clear(); this.failures.clear();
    if (this.refreshFrame !== undefined) cancelAnimationFrame(this.refreshFrame);
    this.refreshFrame = undefined;
    if (!this.viewer.isDestroyed()) this.viewer.scene.requestRender();
  }

  async open(): Promise<void> {
    this.syncContext();
    if (!this.access()) return;
    if (!this.initialized || this.failures.size) await this.synchronize();
    else this.renderList();
  }

  async synchronize(): Promise<void> {
    if (this.disposed) return;
    this.syncContext();
    if (!this.access()) return;
    if (this.refreshing) return this.refreshing;
    if (this.busy || this.poseEditor.isOpen || this.deleting.size) {
      this.setStatus('请先完成当前操作，再刷新高斯泼溅列表。');
      return;
    }
    const signal = this.scope.signal, version = this.mutations;
    const current = () => !signal.aborted && this.access() && version === this.mutations;
    this.refreshing = this.request<GaussianSplatListResponse>('/records', { method: 'GET', signal }).then(response => {
      if (!current()) return;
      const incomingIds = new Set(response.records.map(record => record.id));
      for (const id of this.records.keys()) {
        if (!incomingIds.has(id)) this.forgetRecord(id);
      }
      for (const record of response.records) {
        const previous = this.records.get(record.id);
        if (this.poseEditor.activeId === record.id) continue;
        if (previous && previous.tilesetUrl !== record.tilesetUrl) this.forgetRecord(record.id);
        this.records.set(record.id, record);
        this.failures.delete(record.id);
        const tileset = this.tilesets.get(record.id);
        if (tileset && !tileset.isDestroyed() && previous?.updatedAt !== record.updatedAt) this.applyRecordToTileset(record, tileset);
      }
      this.poseEditor.refreshValidity();
      this.initialized = true;
      this.applyVisibility(this.options.getOverrides?.() ?? this.currentOverrides());
      this.rebalanceCache();
      this.renderList();
      this.options.onChanged?.();
      this.setStatus(this.access()?.canEdit ? '已读取高斯泼溅列表，按个人显隐加载模型。' : '当前账号可查看模型并设置个人显隐。');
    }).catch(error => {
      if (!current()) return;
      this.initialized = false;
      this.setStatus(`读取高斯泼溅列表失败：${errorMessage(error)}`, true);
    }).finally(() => { if (!signal.aborted) this.refreshing = undefined; });
    return this.refreshing;
  }

  private forgetRecord(id: string): void {
    this.records.delete(id);
    if (this.poseEditor.activeId === id) this.poseEditor.refreshValidity();
    this.cancelLoad(id); this.removeRuntimeTileset(id);
    this.visibilityOverrides.delete(id); this.failures.delete(id);
  }

  private visible(record: GaussianSplatRecord) { return this.visibilityOverrides.get(record.id) ?? record.visible; }

  getDisplayItems(): GaussianSplatDisplayItem[] {
    const context = this.access();
    if (!context) return [];
    return [...this.records.values()].map(record => ({
      id: record.id, name: record.name, detail: this.detail(record), visible: this.visible(record),
      canEdit: context.canEdit, available: this.tilesets.has(record.id), loading: this.loads.has(record.id),
    }));
  }

  /** One batch per directory action. Preferences never PATCH global record defaults. */
  applyVisibility(overrides: Record<string, boolean>): void {
    if (!this.access()) return;
    let changed = false;
    for (const record of this.records.values()) {
      const id = record.id, override = overrides[`gaussian-splat:${id}`];
      if (this.visibilityOverrides.get(id) !== override) {
        if (override === undefined) this.visibilityOverrides.delete(id);
        else this.visibilityOverrides.set(id, override);
        changed = true;
      }
      const visible = !this.suspended && this.visible(record);
      const tileset = this.tilesets.get(id);
      if (tileset && !tileset.isDestroyed()) {
        if (this.poseEditor.activeId === id && this.poseEditor.busy && !visible) continue;
        if (tileset.show !== visible) { tileset.show = visible; changed = true; }
      } else if (visible && !this.loads.has(id) && !this.failures.has(id)) {
        void this.load(record);
        changed = true;
      }
      if (!visible && this.loads.has(id)) { this.cancelLoad(id); changed = true; }
    }
    if (!changed) return;
    this.poseEditor.refreshValidity();
    this.rebalanceCache();
    this.renderList();
    this.viewer.scene.requestRender();
  }

  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    this.applyVisibility(this.currentOverrides());
  }
  private currentOverrides() {
    return Object.fromEntries([...this.visibilityOverrides].map(([id, visible]) => [`gaussian-splat:${id}`, visible]));
  }

  setRecordVisible(id: string, visible: boolean): void {
    const record = this.records.get(id);
    if (!this.access() || !record || this.visible(record) === visible) return;
    if (!visible && this.poseEditor.activeId === id && !this.poseEditor.cancel()) {
      this.options.toast('高斯泼溅位置正在保存，请完成后再隐藏。', true);
      return;
    }
    this.applyVisibility({ ...this.currentOverrides(), [`gaussian-splat:${id}`]: visible });
    this.options.onVisibilityChange?.(id, visible);
  }

  async toggleRecordVisible(id: string): Promise<void> {
    const record = this.records.get(id);
    if (record) this.setRecordVisible(id, !this.visible(record));
  }

  locateRecord(id: string): void {
    if (!this.access() || this.suspended) return;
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
    if (!this.access()?.canEdit) { this.options.toast('当前账号没有高斯泼溅编辑权限。', true); return; }
    if (this.deleting.has(id)) return;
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
    const signal = this.scope.signal;
    if (this.busy || !this.access()?.canEdit || this.deleting.has(id)) return false;
    if (this.poseEditor.activeId === id && this.poseEditor.busy) {
      this.options.toast('高斯泼溅位置正在保存，请完成后再删除。', true);
      return false;
    }
    const record = this.records.get(id);
    if (!record) return false;
    const hint = record.sourceKind === 'upload'
      ? `确定删除高斯泼溅“${record.name}”？将同时清理平台切片副本，电脑原文件不受影响。`
      : `确定移除高斯泼溅“${record.name}”？仅删除平台记录，本地原目录不受影响。`;
    if (!window.confirm(hint) || signal.aborted || !this.access()?.canEdit) return false;
    const removed = this.options.prepareRemoval?.(id);
    this.deleting.add(id); this.mutations++; this.renderList();
    try {
      if (this.poseEditor.activeId === id) this.poseEditor.cancel();
      await this.request<{ ok: true }>(`/records/${encodeURIComponent(id)}`, { method: 'DELETE', signal, headers: revisionHeader(record) });
      if (signal.aborted || !this.access()?.canEdit) return false;
      this.forgetRecord(id);
      this.rebalanceCache();
      removed?.();
      this.renderList();
      this.options.onChanged?.();
      this.options.toast(`已移除高斯泼溅：${record.name}`);
      return true;
    } catch (error) {
      if (!signal.aborted) this.options.toast(`删除失败：${errorMessage(error)}`, true);
      return false;
    } finally {
      if (!signal.aborted) { this.deleting.delete(id); this.renderList(); }
    }
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearScope();
    this.poseEditor.dispose();
    this.poseEditorHost.remove();
    this.events.abort();
    this.cards.clear();
    this.root.replaceChildren();
  }

  private removeRuntimeTileset(id: string): void {
    const tileset = this.tilesets.get(id);
    this.tilesets.delete(id);
    if (!tileset) return;
    try {
      if (!tileset.isDestroyed()) tileset.show = false;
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
    tileset.show = !!this.access() && !this.suspended && visible;
    this.viewer.scene.requestRender();
  }

  private rebalanceCache(): void {
    // Preserve the one-model budget. Cesium treats these as cache targets, not
    // a hard GPU limit: visible tiles may still need additional memory.
    const mounted = [...this.tilesets.values()].filter(item => !item.isDestroyed());
    const count = Math.max(1, mounted.filter(item => item.show).length);
    for (const tileset of mounted) {
      const bytes = tileset.show ? Math.floor(CACHE_BYTES / count) : 0;
      const overflow = tileset.show ? Math.floor(CACHE_OVERFLOW_BYTES / count) : 0;
      if (tileset.cacheBytes !== bytes) {
        tileset.cacheBytes = bytes;
        if (!bytes) tileset.trimLoadedTiles?.();
      }
      if (tileset.maximumCacheOverflowBytes !== overflow) tileset.maximumCacheOverflowBytes = overflow;
    }
  }

  private notifyRuntime(): void {
    if (this.disposed || this.refreshFrame !== undefined) return;
    this.refreshFrame = requestAnimationFrame(() => {
      this.refreshFrame = undefined;
      if (this.disposed) return;
      this.renderList(); this.options.onChanged?.();
    });
  }

  private cancelLoad(id: string): void {
    const task = this.loads.get(id);
    if (!task) return;
    this.loads.delete(id); task.finish(false); task.cancel?.();
  }

  private load(record: GaussianSplatRecord): Promise<boolean> {
    const active = this.loads.get(record.id);
    if (active) return active.promise;
    if (!this.access() || this.suspended || !this.visible(record)) return Promise.resolve(false);
    const mounted = this.tilesets.get(record.id);
    if (mounted && !mounted.isDestroyed()) return Promise.resolve(true);
    this.failures.delete(record.id);
    let finish!: (success: boolean) => void;
    const promise = new Promise<boolean>(resolve => { finish = resolve; });
    const task: LoadTask = { record, signal: this.scope.signal, started: false, promise, finish };
    this.loads.set(record.id, task);
    this.pump();
    this.notifyRuntime();
    return promise;
  }

  private pump(): void {
    if (this.disposed || this.suspended) return;
    for (const task of this.loads.values()) {
      if (this.running >= MAX_LOADS) return;
      if (task.started) continue;
      task.started = true; this.running++;
      void this.mountRuntimeTileset(task);
    }
  }

  private async mountRuntimeTileset(task: LoadTask): Promise<void> {
    const { record, signal } = task, { id } = record;
    const current = () => !signal.aborted && this.loads.get(id) === task && this.access()
      && this.records.get(id)?.tilesetUrl === record.tilesetUrl && !this.suspended;
    let candidate: Cesium3DTileset | undefined, success = false, timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const resource = new Resource({ url: record.tilesetUrl });
      // Request.cancel is available on Cesium's scheduler at runtime. The
      // ownership check also covers completed requests and non-cancellable work.
      let abandoned = false;
      const cancellation = new Promise<never>((_, reject) => {
        task.cancel = () => {
          abandoned = true;
          reject(new DOMException('瓦片加载已取消', 'AbortError'));
          (resource.request as typeof resource.request & { cancel?: () => void }).cancel?.();
        };
      });
      timeout = setTimeout(() => { timedOut = true; task.cancel?.(); }, 60_000);
      const loading = Cesium3DTileset.fromUrl(resource, {
        maximumScreenSpaceError: record.maximumScreenSpaceError ?? GAUSSIAN_SPLAT_LIMITS.defaultSse,
        skipLevelOfDetail: false, dynamicScreenSpaceError: false, cacheBytes: 0, maximumCacheOverflowBytes: 0,
      }).then(tileset => {
        // A parser may outlive the network request and the queue slot.
        if (abandoned && !tileset.isDestroyed()) tileset.destroy();
        return tileset;
      });
      candidate = await Promise.race([loading, cancellation]);
      if (!current() || !this.visible(this.records.get(id)!)) return;
      if (timedOut) throw new Error('读取瓦片入口超时');
      this.applyRecordToTileset(this.records.get(id)!, candidate);
      this.viewer.scene.primitives.add(candidate);
      this.tilesets.set(id, candidate);
      this.rebalanceCache();
      success = true;
    } catch (error) {
      if (current()) this.failures.set(id, timedOut ? '读取瓦片入口超时' : errorMessage(error));
    } finally {
      clearTimeout(timeout);
      if (!success && candidate) {
        if (this.tilesets.get(id) === candidate) this.removeRuntimeTileset(id);
        else if (!candidate.isDestroyed()) candidate.destroy();
      }
      this.running--;
      if (this.loads.get(id) === task) { this.loads.delete(id); this.notifyRuntime(); }
      task.finish(success);
      this.pump();
    }
  }

  async retryRecord(id: string): Promise<boolean> {
    const record = this.records.get(id);
    if (!record || !this.access() || this.deleting.has(id)) return false;
    if (!this.visible(record)) this.setRecordVisible(id, true);
    if (this.tilesets.has(id) && !this.tilesets.get(id)!.isDestroyed()) return true;
    return this.load(record);
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="gs-panel">
        <details class="gs-card" data-gs="fileSection" open>
          <summary>导入高斯泼溅文件（自动切片）</summary>
          <div class="gs-actions">
            <input type="file" data-gs="ccFolder" webkitdirectory multiple hidden />
            <button type="button" class="secondary" data-gs="ccBtn">选择 CC 成果目录（自动定位）</button>
          </div>
          <small class="gs-status">请选择包含 tileset.json 和 0 文件夹的目录。仅上传引用的 GLB 和定位矩阵。</small>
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
            <label data-gs="axisFields">坐标朝向
              <select data-gs="upAxis">
                <option value="source" selected>保持源文件朝向</option>
                <option value="z-up">Z 轴朝上</option>
                <option value="y-up">Y 轴朝上</option>
                <option value="y-down">Y 轴朝下（OpenCV/PLY）</option>
              </select>
            </label>
          </div>
          <label data-gs="placementFields">初始放置方式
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

        <details class="gs-card" data-gs="urlSection">
          <summary>本机路径 / 网络 3D Tiles</summary>
          <div data-gs="localSection">
          <label>本机 3DGS 文件或 tileset.json 目录路径
            <input type="text" data-gs="localPath" placeholder="例如 D:\\3DGS\\tileset目录 或 D:\\3DGS\\0.glb" />
          </label>
          <p class="gs-status">CC 可填写成果目录、tileset.json 或 0\\0.glb 的完整路径。自动核对同目录及上一级的配套文件，使用源坐标和朝向。</p>
          <div class="gs-actions">
            <button type="button" class="secondary" data-gs="localBtn">直接读取本机路径并加载</button>
          </div>
          </div>
          <label>网络 3DGS tileset.json 地址
            <input type="url" data-gs="remoteUrl" placeholder="https://example.com/splats/tileset.json" />
          </label>
          <div class="gs-actions">
            <button type="button" class="secondary" data-gs="remoteBtn">加载网络高斯泼溅</button>
          </div>
        </details>

        <p class="gs-status" data-gs="status" role="status" aria-live="polite"></p>
        <div class="gs-actions">
          <button type="button" data-gs="cancelImport" hidden>取消上传或切片</button>
          <button type="button" data-gs="refresh">刷新模型列表</button>
        </div>

        <details class="gs-card" open>
          <summary>高斯泼溅模型 <span class="gs-badge" data-gs="count">0</span></summary>
          <div class="gs-list" data-gs="list"></div>
        </details>
      </div>
    `;
  }

  private q<T extends HTMLElement>(role: string): T {
    return this.root.querySelector<T>(`[data-gs="${role}"]`)!;
  }

  private setStatus(message: string, error = false): void {
    const node = this.q<HTMLElement>('status');
    node.textContent = message;
    node.classList.toggle('is-error', error);
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.renderList();
    const context = this.access();
    this.q('fileSection').hidden = !context?.canEdit;
    this.q('urlSection').hidden = !context?.canEdit;
    this.q('localSection').hidden = !context?.canImportLocal;
    this.q<HTMLButtonElement>('refresh').disabled = busy || !context;
    this.q('cancelImport').hidden = !busy || !this.importing;
    for (const role of ['uploadBtn', 'ccBtn', 'localBtn', 'remoteBtn', 'shDegree', 'upAxis', 'placement', 'lon', 'lat', 'height', 'scale', 'localPath', 'remoteUrl']) {
      this.q<HTMLInputElement>(role).disabled = busy || !context?.canEdit || (role.startsWith('local') && !context.canImportLocal);
    }
  }

  private setFile(file: File | null, matrix?: number[]): void {
    this.selectedFile = file;
    this.ccMatrix = matrix;
    const zone = this.q<HTMLElement>('dropzone');
    zone.classList.remove('dragging');
    zone.classList.toggle('selected', !!file);
    zone.querySelector('strong')!.textContent = file?.webkitRelativePath || file?.name || '选择或拖入 3DGS 文件';
    const note = matrix ? '使用 CC 原始地理坐标和朝向' : /\.glb$/i.test(file?.name ?? '')
      ? '单文件无法读取外部定位信息。CC 模型请选择上方成果目录。' : '已选择，点击下方按钮切片并加载';
    zone.querySelector('small')!.textContent = file
      ? `${(file.size / 1024 / 1024).toFixed(2)} MB · ${note}` : '支持 3DGS .glb、.spz、.ply、.splat';
    this.showPlacementFields();
    if (file) this.setStatus(`已选择 ${file.name}（${(file.size / 1024 / 1024).toFixed(1)} MB）`);
  }

  private showPlacementFields(): void {
    // Local paths share the regular file controls. A pending CC folder must not hide them.
    const ccOnly = !!this.ccMatrix && !(this.access()?.canImportLocal && this.q<HTMLDetailsElement>('urlSection').open);
    for (const name of ['axisFields', 'placementFields', 'customGeoFields']) this.q(name).hidden = ccOnly;
  }

  private bindEvents(): void {
    const signal = this.events.signal;
    const dropzone = this.q<HTMLElement>('dropzone');
    const fileInput = this.q<HTMLInputElement>('file');
    const placement = this.q<HTMLSelectElement>('placement');

    const assignFile = (file: File) => {
      if (this.busy || !this.access()?.canEdit) return;
      this.setFile(file);
    };

    const ccFolder = this.q<HTMLInputElement>('ccFolder');
    this.q('urlSection').addEventListener('toggle', () => this.showPlacementFields(), { signal });
    this.q('ccBtn').addEventListener('click', () => { if (!this.busy) ccFolder.click(); }, { signal });
    ccFolder.addEventListener('change', async () => {
      const files = Array.from(ccFolder.files ?? []);
      ccFolder.value = '';
      if (!files.length || this.busy || !this.access()?.canEdit) return;
      const scope = this.scope.signal;
      this.setFile(null);
      this.setBusy(true);
      try {
        const pair = await readCcFolder(files);
        if (!scope.aborted && this.access()?.canEdit) this.setFile(pair.file, pair.matrix);
      } catch (error) {
        if (!scope.aborted) this.setStatus(errorMessage(error), true);
      } finally {
        if (!scope.aborted) this.setBusy(false);
      }
    }, { signal });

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

    this.q('refresh').addEventListener('click', () => { void this.synchronize(); }, { signal });
    this.q('cancelImport').addEventListener('click', () => {
      this.importing?.abort();
      this.q('cancelImport').hidden = true;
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
      if (this.pickRelease === release) {
        this.pickRelease = null;
        try { release?.(); } catch { /* Release was attempted for this pick only. */ }
      }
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

  private async finalizePlacement(record: GaussianSplatRecord, requested: GaussianSplatPlacementMode,
    signal: AbortSignal, onPicked: () => void): Promise<GaussianSplatRecord> {
    // Old georeferencing and explicit native mode both keep the original frame.
    if (record.stats.georeferenced || record.stats.preserveNative || requested === 'native') return record;
    let transform: GaussianSplatTransform;
    if (requested === 'mapPick') {
      try {
        transform = { ...record.transform, ...await this.pickGroundAnchor() };
        signal.throwIfAborted();
        onPicked();
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
        this.setStatus('已取消地图选点，将使用默认坐标加载，可在“调整位置”中重新选择。');
        return record;
      }
    } else {
      transform = { ...record.transform, ...this.readCoordinates() };
    }
    signal.throwIfAborted();
    if (!this.access()?.canEdit) throw new Error('项目或账号权限已变化。');
    const result = await this.request<{ record: GaussianSplatRecord }>(`/records/${encodeURIComponent(record.id)}`, {
      method: 'PATCH', signal, headers: { 'Content-Type': 'application/json', ...revisionHeader(record) },
      body: JSON.stringify({ placementMode: requested, transform }),
    });
    return result.record;
  }

  private readCoordinates() {
    const [longitude, latitude, height, scale] = ['lon', 'lat', 'height', 'scale'].map(key => this.q<HTMLInputElement>(key).valueAsNumber);
    if (![longitude, latitude, height, scale].every(Number.isFinite) || scale < 0.0001 || Math.abs(longitude) > 180 || Math.abs(latitude) > 90) {
      throw new Error('自定义经纬度、高程或比例无效。');
    }
    return { longitude, latitude, height, scale };
  }

  private handleUploadImport() { return this.importRecord('file'); }
  private handleLocalImport() { return this.importRecord('local'); }
  private handleRemoteImport() { return this.importRecord('remote'); }

  private async importRecord(kind: 'file' | 'local' | 'remote'): Promise<void> {
    // Keep the initial catalogue intact when importing immediately after login.
    const initialScope = this.scope.signal;
    let canLocate = this.options.reserveCamera?.() ?? (() => true);
    if (this.refreshing) await this.refreshing;
    if (initialScope.aborted) return;
    const context = this.access();
    if (this.busy || this.poseEditor.isOpen || this.deleting.size) { this.options.toast('请先完成当前操作。', true); return; }
    if (!context?.canEdit || (kind === 'local' && !context.canImportLocal)) {
      this.options.toast('当前账号无权执行此导入。', true); return;
    }
    const file = this.selectedFile;
    const path = this.q<HTMLInputElement>('localPath').value.trim();
    const url = this.q<HTMLInputElement>('remoteUrl').value.trim();
    if (kind === 'file' && !file) { this.options.toast('请先选择 3DGS .glb、.spz、.ply 或 .splat 文件', true); return; }
    if (kind === 'local' && !path) { this.options.toast('请填写本机 3DGS 文件或 tileset.json 目录的完整路径', true); return; }
    if (kind === 'remote' && !url) { this.options.toast('请填写网络 3DGS tileset.json 地址', true); return; }
    const cc = kind === 'file' ? this.ccMatrix : undefined;
    const placementMode = cc ? 'native' : this.q<HTMLSelectElement>('placement').value as GaussianSplatPlacementMode;
    const shDegree = this.q<HTMLSelectElement>('shDegree').value;
    const upAxis = cc ? 'source' : this.q<HTMLSelectElement>('upAxis').value as GaussianSplatUpAxis;
    const signal = this.scope.signal, owner = this.importing = new AbortController();
    const version = ++this.mutations;
    this.setBusy(true);
    let stageTimer: ReturnType<typeof setTimeout> | undefined;
    let committed = false;
    try {
      if (kind !== 'remote' && placementMode === 'customGeo') this.readCoordinates();
      if (kind === 'file' && file!.size > GAUSSIAN_SPLAT_LIMITS.maxUploadBytes) throw new Error('文件超过单次上传大小限制。');
      const endpoint = kind === 'file' ? '/import?' + new URLSearchParams({ name: file!.name, shDegree, upAxis, placementMode })
        : kind === 'local' ? '/import-local' : '/import-remote';
      this.setStatus(kind === 'file' ? `正在上传并切片 ${file!.name}…` : kind === 'local' ? '正在读取本机高斯泼溅模型…' : '正在连接网络 3D Tiles…');
      const showStage = async () => {
        if (owner !== this.importing || owner.signal.aborted) return;
        try {
          const { stage } = await this.request<{ stage: 'uploading' | 'tiling' | 'saving' | 'idle' }>('/status', { method: 'GET', signal: owner.signal });
          if (owner !== this.importing || owner.signal.aborted) return;
          if (stage !== 'idle') this.setStatus({ uploading: '正在读取源文件…', tiling: '正在切片…', saving: '正在登记模型…' }[stage]);
          stageTimer = setTimeout(showStage, 2000);
        } catch { /* Progress is optional. The import response carries the actual result. */ }
      };
      if (kind !== 'remote') stageTimer = setTimeout(showStage, 1000);
      const result = await this.request<{ record: GaussianSplatRecord; warning?: string }>(endpoint, {
        method: 'POST', signal: owner.signal,
        headers: { 'Content-Type': kind === 'file' ? 'application/octet-stream' : 'application/json',
          ...(cc ? { 'X-Cesium-CC-Transform': JSON.stringify(cc) } : {}) },
        body: kind === 'file' ? file! : JSON.stringify(kind === 'local' ? { path, shDegree, upAxis, placementMode } : { url }),
      });
      signal.throwIfAborted(); owner.signal.throwIfAborted();
      committed = true;
      clearTimeout(stageTimer);
      this.importing = undefined;
      this.q('cancelImport').hidden = true;
      if (result.warning) this.options.toast(result.warning);
      const record = kind === 'remote' ? result.record : await this.finalizePlacement(result.record, placementMode, signal, () => {
        // Capture the user's map click before the asynchronous position save.
        canLocate = this.options.reserveCamera?.() ?? canLocate;
      });
      signal.throwIfAborted();
      if (!this.access()?.canEdit) return;
      this.records.set(record.id, record);
      this.setBusy(false);
      this.setStatus(`模型已登记，正在加载 ${record.name}…`);
      this.renderList(); this.options.onChanged?.();
      const loaded = await this.load(record);
      if (signal.aborted || version !== this.mutations || !this.records.has(record.id)) return;
      if (!loaded) {
        const error = this.failures.get(record.id);
        this.setStatus(error ? `模型已登记，加载失败：${error}。可在列表中重试。` : '模型已登记。', !!error);
        return;
      }
      if (canLocate() && this.visible(record) && !this.poseEditor.isOpen) this.locateRecord(record.id);
      this.setStatus(`已加载：${record.name}（${formatRecordDetail(record)}）。需要微调位置时，请点击“调整位置”。`);
      this.options.toast(`高斯泼溅已加载：${record.name}`);
    } catch (error) {
      if (signal.aborted || version !== this.mutations) return;
      const reason = owner.signal.aborted ? '已取消导入。若服务端已完成登记，请刷新列表核对。'
        : (committed ? '模型已登记，请刷新列表核对位置。' : '导入失败：') + errorMessage(error);
      this.setStatus(reason, !owner.signal.aborted);
      this.options.toast(reason, !owner.signal.aborted);
    } finally {
      clearTimeout(stageTimer);
      if (this.importing === owner) this.importing = undefined;
      if (!signal.aborted && version === this.mutations && this.busy) this.setBusy(false);
    }
  }

  private detail(record: GaussianSplatRecord): string {
    const error = this.failures.get(record.id);
    const state = error ? '加载失败：' + error : this.loads.has(record.id) ? '加载中'
      : this.tilesets.has(record.id) ? '已加载' : '已登记';
    return `${state} · ${formatRecordDetail(record)}`;
  }

  private makeCard(id: string): Card {
    const row = document.createElement('div');
    row.className = 'gs-item'; row.dataset.gsRecordId = id;
    const head = document.createElement('div');
    head.className = 'gs-item-head';
    const title = document.createElement('span');
    title.className = 'gs-item-title'; head.append(title);
    const meta = document.createElement('div');
    meta.className = 'gs-item-meta';
    const buttons = document.createElement('div');
    buttons.className = 'gs-item-buttons';
    const button = (label: string, run: () => void) => {
      const item = document.createElement('button');
      item.type = 'button'; item.textContent = label;
      item.addEventListener('click', run);
      buttons.append(item);
      return item;
    };
    const toggle = button('显示', () => { void this.toggleRecordVisible(id); });
    const locate = button('定位', () => this.locateRecord(id));
    const retry = button('重试加载', () => { void this.retryRecord(id); });
    const edit = button('调整位置', () => this.editRecord(id));
    const remove = button('删除', () => { void this.removeRecord(id); });
    row.append(head, meta, buttons);
    return { row, title, meta, toggle, locate, retry, edit, remove };
  }

  private renderList(): void {
    const list = this.q<HTMLElement>('list'), count = this.q<HTMLElement>('count');
    const context = this.access();
    const size = context ? this.records.size : 0;
    if (count.textContent !== String(size)) count.textContent = String(size);
    for (const [id, card] of this.cards) {
      if (!context || !this.records.has(id)) { this.cards.delete(id); card.row.remove(); }
    }
    if (!size) {
      if (!list.querySelector('.gs-empty')) list.innerHTML = '<p class="gs-empty">尚未加载高斯泼溅模型。</p>';
      return;
    }
    list.querySelector('.gs-empty')?.remove();
    for (const record of this.records.values()) {
      const { id, name } = record;
      let card = this.cards.get(id);
      if (!card) { card = this.makeCard(id); this.cards.set(id, card); list.append(card.row); }
      const visible = this.visible(record), editing = this.poseEditor.activeId === id, failed = this.failures.has(id);
      const detail = this.detail(record), deleting = this.deleting.has(id);
      const signature = JSON.stringify([name, detail, visible, editing, deleting, context!.canEdit, this.busy]);
      if (card.signature === signature) continue;
      card.signature = signature;
      card.row.classList.toggle('is-editing', editing);
      card.row.classList.toggle('is-error', failed);
      card.title.textContent = name; card.title.title = name;
      card.meta.textContent = detail;
      card.toggle.textContent = visible ? '隐藏' : '显示';
      card.toggle.disabled = deleting;
      card.locate.disabled = deleting || !this.tilesets.has(id);
      card.retry.hidden = !failed; card.retry.disabled = deleting;
      card.edit.hidden = card.remove.hidden = !context!.canEdit;
      card.edit.disabled = this.busy || deleting || !visible || !this.tilesets.has(id);
      card.remove.disabled = this.busy || deleting;
    }
  }
}
