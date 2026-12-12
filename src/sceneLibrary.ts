import type { SavedReplaySettings } from "./videoArFusion";
import type { SavedVideoOverlaySettings } from "./videoModelOverlay";
import {
  Cartesian3, Cesium3DTileset, Color, CzmlDataSource, GeoJsonDataSource, IonResource,
  KmlDataSource, Matrix4, Model, UrlTemplateImageryProvider, type Viewer,
} from "cesium";
import { capturePresentationCamera, restorePresentationCamera, type PresentationCamera } from './presentationCameraSnapshot';
import { readCadImportInWorker } from "./cadImportWorkerClient";
import type { CadLoadRegistry } from "./cadLoadRegistry";
import { loadCadPrimitiveCollection } from "./cadPrimitiveLoader";
import { clampCadToScene, getCadBoundingSphere, getCadModelSamplingExclusions, loadCadImport, useSampledCadHeights } from "./dxfLoader";
import { loadLocalImagery, type LocalImageryResult } from "./localImagery";
import type { ModelEditor } from "./modelEditor";
import { applyModelAppearance } from "./modelAppearance";
import { validatePhotogrammetryTransform, type PhotogrammetryTransform } from "./photogrammetryTransform";
import type { ImportRecord } from "./types";
import { LibraryRequestError, libraryRequest, jsonRequest, type LibraryRecord, type LibrarySettings, type LibraryKind, type LibraryFile, type LibraryListing, type SceneView } from "./projectLibrary";

type Hooks = {
  viewer: Viewer; getImports: () => ImportRecord[];
  cadLoads: CadLoadRegistry;
  addImport: (name: string, kind: ImportRecord["kind"], resource: unknown, id: string, metadata?: Pick<ImportRecord, "representation" | "boundingSphere"> & { visible?: boolean }) => string;
  removeImport: (item: ImportRecord) => void; modelEditor: ModelEditor;
  waitForModelReady: (model: Model, timeout: number) => Promise<void>;
  cacheGisBoundingSphere: (id: string, data: GeoJsonDataSource | KmlDataSource | CzmlDataSource) => Promise<void>;
  replaceImagery: (result: LocalImageryResult) => void;
  clearImagery?: () => void;
  removeVideoCache?: (id: string) => Promise<void>;
  reconcileDeletedVideoCaches?: (ids: readonly string[]) => Promise<Array<{ id: string; error: string }>>;
  setBasemap: (kind: string) => void; getBasemap: () => string;
  notify: (message: string, error?: boolean) => void;
  restoreVideo: (files: Record<string, File>, settings: SavedReplaySettings | SavedVideoOverlaySettings, recordId?: string, checkCurrent?: () => void) => Promise<void>;
  shouldSaveView?: () => boolean;
  clearVideo: () => void;
  layersChanged: () => void;
  canReadRecord?: (record: Pick<LibraryRecord, "kind">) => boolean;
  canEditRecord?: (record: Pick<LibraryRecord, "kind">) => boolean;
  getActorId?: () => string | undefined;
  getProjectId?: () => string | undefined;
  /** Explicit edit grant; the server remains the final authorization boundary. */
  canEditPhotogrammetry?: (record: LibraryRecord) => boolean;
  /** The current project/account/access identity; a late restore cannot enter a new context. */
  getContextKey?: () => string;
  /** Photography also tracks edit-grant changes without invalidating unrelated restores. */
  getPhotogrammetryContextKey?: () => string;
  libraryChanged?: () => void;
  /** Establish the project/access identity before any asynchronous resource restore. */
  prepareStartup?: () => Promise<void>;
  /** Capture the initiating display scope; invoke only after durable deletion. */
  prepareRecordDeletion?: (id: string) => (() => void) | undefined;
};
type Draft = { owner: string; id: string; name: string; kind: LibraryKind; settings: LibrarySettings; files: Record<string, { name: string; blob: Blob }>; copy?: { type: "tiles"; path: string } | { type: "model"; url: string } };
type RestoreRequest = { context: string | undefined; slot?: 'imagery' | 'video'; sequence: number };
type RecordUpdate = { visible?: boolean; settings?: LibrarySettings };
export type VideoOverlaySaveProgress = { phase: "uploading" | "committing"; loaded: number; total: number };
export type VideoOverlaySchemeSummary = { id: string; name: string; updatedAt: string; active: boolean; saving: boolean; error?: string };
function videoSchemeName(record: Pick<LibraryRecord, "name" | "settings">): string {
  const name = record.settings.video?.schemeName;
  return record.settings.video?.mode === "cc-overlay" && typeof name === "string" && name.trim() ? name.trim() : record.name;
}
export class SceneLibrary {
  readonly records = new Map<string, LibraryRecord>();
  private failures = new Map<string, string>();
  private drafts = new Map<string, Draft>();
  private saving = new Set<string>();
  private restoring = new Set<string>();
  private updates = new Map<string, RecordUpdate>();
  private readonly updateContexts = new WeakMap<RecordUpdate, string>();
  private videoEditBase?: { record: LibraryRecord; context: string };
  private updateTimer = 0;
  private flushTail: Promise<void> = Promise.resolve();
  private photogrammetryCommits = new Set<string>();
  private pending = 0;
  private starting = true;
  private error = "";
  private activeImageryId = "";
  private activeVideoId = "";
  private deleting = new Set<string>();
  private unloading = new Set<string>();
  private deleted = new Set<string>();
  private cleanupPending = new Map<string, { name: string; kind: LibraryKind }>();
  private cameraTimer = 0;
  private viewWriter?: string;
  private viewSequence = 0;
  private pendingView?: { view: SceneView; context?: string };
  private startupView?: SceneView;
  private viewReady = false;
  private startupViewAllowed = true;
  private lastMapView?: SceneView;
  private presentationCamera?: PresentationCamera;
  private restoredPresentationCamera?: PresentationCamera;
  private saveProgress = new Map<string, VideoOverlaySaveProgress>();
  private schemeRefreshGeneration = 0;
  private readonly restoreSequences = { imagery: 0, video: 0 };
  // Unlike restore sequences, a save completion is not a new input choice.
  private videoSelectionIntent = 0;
  private videoRestoreTail: Promise<void> = Promise.resolve();
  ready: Promise<void> = Promise.resolve();
  /** The catalogue is available before potentially slow GPU restoration finishes. */
  catalogueReady: Promise<void> = Promise.resolve();
  private catalogueLoaded?: () => void;
  /** Photography and model restores have settled. CAD draping and video may still be pending. */
  sceneReady: Promise<void> = Promise.resolve();
  private sceneLoaded?: () => void;
  constructor(private hooks: Hooks) {
    window.addEventListener("beforeunload", event => {
      if (this.pending || this.updates.size || this.drafts.size || this.photogrammetryCommits.size) { event.preventDefault(); event.returnValue = ""; }
    });
    window.addEventListener("pagehide", () => { this.flushView(); void this.flush(true); });
    hooks.viewer.camera.moveEnd.addEventListener(() => {
      if (this.presentationCamera) return;
      const restored = this.restoredPresentationCamera;
      this.restoredPresentationCamera = undefined;
      if (restored && this.cameraAt(restored)) return;
      this.saveView();
    });
    const camera = hooks.viewer.camera;
    const initialPosition = Cartesian3.clone(camera.positionWC), initialDirection = Cartesian3.clone(camera.directionWC), initialUp = Cartesian3.clone(camera.upWC);
    camera.moveStart.addEventListener(() => {
      // Cesium can emit main's initial setView on its next frame, after this
      // library is constructed and orthonormalize its axes by a few floating-point
      // ulps. Ignore only that numerical noise; earth-centered coordinates must
      // not enlarge the tolerance through a relative epsilon.
      if (!Cartesian3.equalsEpsilon(camera.positionWC, initialPosition, 0, 1e-6)
        || !Cartesian3.equalsEpsilon(camera.directionWC, initialDirection, 0, 1e-12)
        || !Cartesian3.equalsEpsilon(camera.upWC, initialUp, 0, 1e-12)) this.markSceneInteraction();
    });
  }
  /** A late background restore must not move a camera the user has already taken over. */
  markSceneInteraction(): void { this.startupViewAllowed = false; }
  private restoreStartupView(): void {
    const view = this.startupView;
    this.startupView = undefined;
    if (!view || !this.startupViewAllowed || this.presentationCamera) return;
    this.hooks.viewer.camera.cancelFlight();
    this.hooks.viewer.camera.setView({ destination: Cartesian3.fromArray(view.position),
      orientation: { direction: Cartesian3.fromArray(view.direction), up: Cartesian3.fromArray(view.up) } });
  }
  /** Presentation presets own the camera only until the user returns to their workbench. */
  beginPresentationCamera(): void {
    if (this.presentationCamera) return;
    // A requested early preset must return to the saved workbench, even while CAD/video load.
    if (this.starting) {
      this.restoreStartupView();
      this.markSceneInteraction();
      if (this.hooks.shouldSaveView?.() !== false) this.lastMapView = this.captureView();
    }
    this.presentationCamera = capturePresentationCamera(this.hooks.viewer);
  }
  endPresentationCamera(): void {
    const saved = this.presentationCamera;
    if (!saved) return;
    this.hooks.viewer.camera.cancelFlight();
    if (restorePresentationCamera(this.hooks.viewer, saved)) {
      this.restoredPresentationCamera = saved;
    }
    this.presentationCamera = undefined;
  }
  private cameraAt(view: PresentationCamera): boolean {
    const { camera, scene } = this.hooks.viewer;
    return scene.mode === view.mode && Matrix4.equals(camera.transform, view.transform)
      && Cartesian3.equalsEpsilon(camera.position, view.position, 0, 1e-6)
      && Cartesian3.equalsEpsilon(camera.direction, view.direction, 0, 1e-12)
      && Cartesian3.equalsEpsilon(camera.up, view.up, 0, 1e-12)
      && Matrix4.equalsEpsilon(camera.frustum.projectionMatrix, view.frustum.projectionMatrix, 1e-12);
  }
  /** Manual source intent wins immediately, including while a saved file is still downloading.
   * Do not clear the current decoder, active record or saved data here. */
  invalidatePendingVideoRestore(): () => boolean {
    ++this.restoreSequences.video; ++this.videoSelectionIntent;
    return this.captureVideoSelectionGuard();
  }
  /** Capture before an upload: completing an older save must not select it over newer input. */
  captureVideoSelectionGuard(): () => boolean {
    const context = this.hooks.getContextKey?.(), intent = this.videoSelectionIntent;
    return () => context === this.hooks.getContextKey?.() && intent === this.videoSelectionIntent;
  }
  get activeVideoRecordId(): string { return this.activeVideoId; }
  get activeImageryRecordId(): string { return this.activeImageryId; }
  owns(id: string): boolean { return this.records.has(id) || this.drafts.has(id) || this.cleanupPending.has(id); }
  listVideoOverlaySchemes(): VideoOverlaySchemeSummary[] {
    return [...this.records.values()].filter(record => record.kind === "Drone Video" && record.settings.video?.mode === "cc-overlay" && this.hooks.canReadRecord?.(record) !== false)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .map(record => ({ id: record.id, name: videoSchemeName(record), updatedAt: record.updatedAt, active: record.id === this.activeVideoId,
        saving: this.saveProgress.has(record.id) || this.updates.has(record.id), ...(this.failures.has(record.id) ? { error: this.failures.get(record.id) } : {}) }));
  }
  async refreshVideoOverlaySchemes(): Promise<VideoOverlaySchemeSummary[]> {
    const generation = ++this.schemeRefreshGeneration, context = this.hooks.getContextKey?.();
    const previous = new Map([...this.records.values()].filter(record => record.kind === "Drone Video" && record.settings.video?.mode === "cc-overlay").map(record => [record.id, record.updatedAt]));
    const listing = await libraryRequest<LibraryListing>("/records");
    if (generation !== this.schemeRefreshGeneration || context !== this.hooks.getContextKey?.()) return this.listVideoOverlaySchemes();
    const incoming = listing.records.filter(record => !this.deleted.has(record.id) && !this.deleting.has(record.id) && record.kind === "Drone Video" && record.settings.video?.mode === "cc-overlay" && this.hooks.canReadRecord?.(record) !== false);
    const available = new Set(incoming.map(record => record.id));
    for (const [id, updatedAt] of previous) {
      if (!available.has(id) && !this.deleting.has(id) && this.records.get(id)?.updatedAt === updatedAt && !this.drafts.has(id) && !this.updates.has(id) && !this.saveProgress.has(id)) this.records.delete(id);
    }
    for (const record of incoming) {
      const current = this.records.get(record.id);
      if (!current || current.updatedAt <= record.updatedAt) this.records.set(record.id, record);
    }
    this.render(); return this.listVideoOverlaySchemes();
  }
  get busy() { return this.starting || this.pending > 0 || this.restoring.size > 0 || Boolean(this.photogrammetryCommits?.size) || Boolean(this.hooks.cadLoads?.values().length); }
  /** Read-only startup/restore feedback for scene summaries. */
  get loadError(): string { return this.error; }
  start() {
    this.catalogueReady = new Promise(resolve => { this.catalogueLoaded = resolve; });
    this.sceneReady = new Promise(resolve => { this.sceneLoaded = resolve; });
    this.ready = this.initialize();
    return this.ready;
  }
  private async initialize() {
    const startupVideoIntent = this.videoSelectionIntent;
    const initialVideoCurrent = this.captureVideoSelectionGuard();
    this.render();
    try {
      const listing = await libraryRequest<LibraryListing>("/records");
      this.startupView = listing.view;
      for (const record of listing.records) if (!this.deleted.has(record.id) && !this.deleting.has(record.id)) this.records.set(record.id, record);
      for (const problem of listing.problems) if (problem.deleted && problem.kind) {
        this.deleted.add(problem.id);
        this.cleanupPending.set(problem.id, { name: problem.name || problem.id, kind: problem.kind });
      }
      const cacheFailures = await this.hooks.reconcileDeletedVideoCaches?.(listing.deletedVideoIds ?? []) ?? [];
      for (const failed of cacheFailures) {
        this.deleted.add(failed.id);
        this.cleanupPending.set(failed.id, { name: "已删除融合方案（缓存清理待完成）", kind: "Drone Video" });
        listing.problems.push({ ...failed, deleted: true, kind: "Drone Video" });
      }
      this.catalogueLoaded?.(); this.catalogueLoaded = undefined;
      if (listing.problems.length) this.error = listing.problems.map(p => p.error).join("；");
      // Catalogue consumers may initialize in parallel, but resources must capture
      // the settled permission identity rather than an anonymous startup context.
      await this.hooks.prepareStartup?.();
      const preparedVideoCurrent = this.captureVideoSelectionGuard();
      const startupVideoCurrent = () => startupVideoIntent === this.videoSelectionIntent
        && (this.hooks.prepareStartup ? preparedVideoCurrent() : initialVideoCurrent());
      const selectedImagery = listing.view?.activeImageryId || listing.records.filter(r => r.kind === "Imagery").at(-1)?.id;
      const selectedVideo = listing.view?.activeVideoId || listing.records.filter(r => r.kind === "Drone Video").at(-1)?.id;
      // Preserve dependency barriers: model-clamped CAD needs all model sources;
      // shared imagery/video slots retain their original sequential activation.
      // Two independent loaders overlap network/GPU waits without an unbounded burst.
      for (const kind of ["3D Tiles", "Model", "CAD", "GIS", "Imagery", "Drone Video"] as const) {
        const records = listing.records.filter(record => record.kind === kind
          && (kind !== 'Imagery' || record.id === selectedImagery)
          && (kind !== 'Drone Video' || record.id === selectedVideo));
        let next = 0;
        const concurrency = kind === '3D Tiles' || kind === 'Model' ? 2 : 1;
        await Promise.all(Array.from({ length: Math.min(concurrency, records.length) }, async () => {
          while (next < records.length) {
            const record = records[next++];
            if (kind === 'Drone Video' && !startupVideoCurrent()) continue;
            await this.restore(record.id);
          }
        }));
        if (kind === "Model") { this.sceneLoaded?.(); this.sceneLoaded = undefined; }
      }
      if (listing.view) {
        const v = listing.view;
        // Avoid requesting site-level photography detail while CAD is compiling.
        // A user who navigated during restoration retains control of the camera.
        this.restoreStartupView();
        if (v.basemap !== "local" || this.activeImageryId) this.hooks.setBasemap(v.basemap);
        const select = document.querySelector<HTMLSelectElement>("#basemap");
        if (select) select.value = this.hooks.getBasemap();
      }
      if (!this.presentationCamera && this.hooks.shouldSaveView?.() !== false) this.lastMapView = this.captureView();
      else this.lastMapView ??= listing.view;
      this.viewReady = true;
    } catch (error) { this.error = this.message(error); }
    finally {
      this.catalogueLoaded?.(); this.catalogueLoaded = undefined;
      this.sceneLoaded?.(); this.sceneLoaded = undefined; this.startupView = undefined;
      this.starting = false; this.render();
    }
  }
  private message(error: unknown) { return error instanceof Error ? error.message : String(error); }
  private beginRestore(kind: LibraryKind): RestoreRequest {
    const slot = kind === 'Imagery' ? 'imagery' : kind === 'Drone Video' ? 'video' : undefined;
    if (slot === 'video') ++this.videoSelectionIntent;
    return { context: this.hooks.getContextKey?.(), slot, sequence: slot ? ++this.restoreSequences[slot] : 0 };
  }
  private restoreIsCurrent(request: RestoreRequest): boolean {
    return request.context === this.hooks.getContextKey?.()
      && (!request.slot || request.sequence === this.restoreSequences[request.slot]);
  }
  private checkRestore(record: LibraryRecord, request: RestoreRequest): void {
    if (!this.restoreIsCurrent(request)) throw new DOMException('资料选择或项目已变化，已丢弃旧加载结果', 'AbortError');
    if (this.deleted.has(record.id) || this.deleting.has(record.id) || this.unloading.has(record.id) || !this.records.has(record.id))
      throw new DOMException('资料已删除或移出场景，已取消加载', 'AbortError');
    if (this.hooks.canReadRecord?.(record) === false) throw new Error('当前账号没有此类资料权限，已取消加载');
  }
  /** Video decoders are shared and cannot be staged as independent Cesium resources.
   * Serialize their activation, while stale reads never reach the decoder at all. */
  private commitVideo(record: LibraryRecord, request: RestoreRequest, activate: (checkCurrent: () => void) => Promise<void>): Promise<void> {
    const task = this.videoRestoreTail.catch(() => undefined).then(async () => {
      const checkCurrent = () => this.checkRestore(record, request);
      checkCurrent();
      // The controller checks at its own commit boundary and releases only the
      // session it still owns. A global clear here could erase a newer manual import.
      await activate(checkCurrent);
      checkCurrent();
    });
    this.videoRestoreTail = task.catch(() => undefined);
    return task;
  }
  // Only an explicit retry by the same project/account may reclaim a failed
  // draft after login. An in-flight attempt also pins the access generation.
  private draftOwner() {
    const actor = this.hooks.getActorId?.(), project = this.hooks.getProjectId?.();
    if ((this.hooks.getActorId && !actor) || (this.hooks.getProjectId && !project)) return undefined;
    return JSON.stringify([project ?? this.hooks.getContextKey?.(), actor]);
  }
  private canUseDraft(draft: Draft) {
    const matches = draft.owner ? draft.owner === this.draftOwner() : !this.hooks.getActorId && !this.hooks.getProjectId;
    return matches && this.hooks.canReadRecord?.(draft) !== false
      && this.hooks.canEditRecord?.(draft) !== false;
  }
  async save(id: string, name: string, kind: LibraryKind, settings: LibrarySettings, files: Draft["files"] = {}, copy?: Draft["copy"], reportProgress?: (progress: VideoOverlaySaveProgress) => void) {
    if (this.deleted.has(id) || this.deleting.has(id)) throw new Error("资料已删除，请重新导入后保存");
    if (this.saving.has(id)) throw new Error("该资料正在保存，请稍候");
    const context = this.editContext(), owner = this.draftOwner(), previous = this.drafts.get(id);
    if (!owner || (previous && (!this.canUseDraft(previous) || previous.kind !== kind)))
      throw new Error("请在原工程使用原账号登录，核验编辑权限后再重试保存。");
    const draft: Draft = { owner, id, name, kind, settings, files, copy };
    const check = () => {
      if (context !== this.editContext() || !this.canUseDraft(draft))
        throw new Error("项目、账号或编辑权限已变化，请在原工程核验后重试保存。");
    };
    check();
    const headers = this.actorHeaders();
    this.drafts.set(id, draft);
    this.saving.add(id);
    this.pending++; this.render();
    try {
      if (previous) {
        check();
        const response = await fetch("/__library/records/" + id, { cache: "no-store", headers });
        check();
        if (response.ok) {
          const recovered = await response.json() as LibraryRecord;
          check();
          if (recovered.id !== id || recovered.kind !== kind) throw new Error("保存结果与原草稿不一致，请核验资料");
          this.records.set(id, recovered); this.drafts.delete(id); this.failures.delete(id); this.error = "";
          return recovered;
        }
        if (response.status !== 404) throw new Error("暂时无法核实上次保存结果，请稍后重试");
      }
      const savedFiles: Record<string, LibraryFile> = {};
      const total = Object.values(files).reduce((sum, file) => sum + file.blob.size, 0); let uploaded = 0;
      const progress = (phase: VideoOverlaySaveProgress["phase"], loaded: number) => {
        const value = { phase, loaded, total }; this.saveProgress.set(id, value); reportProgress?.(value); this.render();
      };
      for (const [slot, file] of Object.entries(files)) {
        check();
        if (kind === "Drone Video") {
          progress("uploading", uploaded);
          check();
          savedFiles[slot] = await this.uploadVideoFile(id, slot, file, headers, check, loaded => progress("uploading", uploaded + loaded));
          uploaded += file.blob.size;
        } else savedFiles[slot] = await libraryRequest<LibraryFile>("/records/" + id + "/files/" + slot + "?name=" + encodeURIComponent(file.name), { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: file.blob });
      }
      check();
      const savedSettings = { ...settings };
      if (copy) {
        const request = jsonRequest("POST", copy);
        const file = await libraryRequest<LibraryFile>("/records/" + id + "/copy", { ...request, headers: { ...request.headers, ...headers } });
        check();
        if (copy.type === "tiles") { savedSettings.url = file.url; savedSettings.localPath = copy.path; savedFiles.tiles = file; }
        else savedFiles.data = file;
      }
      if (kind === "Drone Video") progress("committing", total);
      check();
      const request = jsonRequest("PUT", {
        version: 1, id, name, kind, visible: true, createdAt: "", updatedAt: "", settings: savedSettings, files: savedFiles,
      });
      const record = await libraryRequest<LibraryRecord>("/records/" + id, { ...request, headers: { ...request.headers, ...headers } });
      // A standalone replay host keeps a confirmed save in its single shared
      // catalogue. Its selection guard decides whether to activate the video.
      if (kind !== "Drone Video" || this.hooks.getActorId || this.hooks.getProjectId) check();
      this.records.set(id, record); this.failures.delete(id); this.drafts.delete(id); this.error = "";
      return record;
    } catch (error) {
      this.error = "资料尚未确认保存。请在原工程的资料库重试，保存完成前不要关闭浏览器或服务。";
      this.failures.set(id, this.message(error)); throw error;
    } finally { this.saving.delete(id); this.saveProgress.delete(id); this.pending--; this.render(); }
  }
  private uploadVideoFile(id: string, slot: string, file: { name: string; blob: Blob }, headers: Record<string, string>, check: () => void, progress: (loaded: number) => void): Promise<LibraryFile> {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", "/__library/records/" + id + "/files/" + slot + "?name=" + encodeURIComponent(file.name));
      request.setRequestHeader("X-Cesium-Library", "1"); request.setRequestHeader("Content-Type", "application/octet-stream");
      for (const [key, value] of Object.entries(headers)) request.setRequestHeader(key, value);
      request.responseType = "json";
      request.upload.onprogress = event => {
        try { check(); } catch (error) { reject(error); request.abort(); return; }
        progress(Math.min(file.blob.size, event.loaded));
      };
      request.onload = () => {
        try { check(); } catch (error) { reject(error); return; }
        const body = request.response as (LibraryFile & { error?: string }) | null;
        if (request.status < 200 || request.status >= 300 || body?.error || !body?.url) {
          reject(new Error(body?.error || `录像上传失败（HTTP ${request.status}），保存草稿已保留`)); return;
        }
        progress(file.blob.size); resolve(body);
      };
      request.onerror = () => reject(new Error("录像上传连接中断，保存草稿已保留，可稍后重试"));
      request.onabort = () => reject(new Error("录像上传已中断，保存草稿已保留"));
      request.send(file.blob);
    });
  }
  private editContext() {
    return JSON.stringify([this.hooks.getContextKey?.(), this.hooks.getPhotogrammetryContextKey?.(), this.hooks.getActorId?.()]);
  }
  private actorHeaders(): Record<string, string> {
    const actor = this.hooks.getActorId?.();
    return actor ? { "X-Cesium-Expected-Actor": encodeURIComponent(actor) } : {};
  }
  private writable(id: string, context: string) {
    const record = this.records.get(id);
    return !!record && !this.deleting.has(id) && this.editContext() === context
      && this.hooks.canReadRecord?.(record) !== false && this.hooks.canEditRecord?.(record) !== false;
  }
  private enqueue(id: string, patch: RecordUpdate, context: string) {
    // Keep ownership separate from the user data sent to the server.
    this.updateContexts.set(patch, context);
    this.updates.set(id, patch);
  }
  queueUpdate(id: string, patch: RecordUpdate) {
    if (!this.records.has(id) || this.restoring.has(id) || this.deleting.has(id)) return;
    const context = this.editContext(), queued = this.updates.get(id);
    const previous = queued && this.updateContexts.get(queued) === context ? queued : undefined;
    if (!this.writable(id, context)) {
      this.updates.delete(id);
      if (patch.settings) { this.failures.set(id, "当前账号没有资料编辑权限，更改未保存。"); this.render(); }
      return;
    }
    this.enqueue(id, { ...previous, ...patch, settings: { ...previous?.settings, ...patch.settings } }, context);
    if (!this.updateTimer) this.updateTimer = window.setTimeout(() => { this.updateTimer = 0; void this.flush(); }, 120);
    this.render();
  }
  private flush(keepalive = false) {
    this.flushTail = this.flushTail.catch(() => undefined).then(() => this.writeUpdates(keepalive));
    return this.flushTail;
  }
  /** A confirmed photography edit is one awaited PATCH, never a background retry.
   * Earlier queued edits settle first; a failed explicit save stays in the editor
   * and cannot unexpectedly write after its preview has been cancelled. */
  async commitPhotogrammetryTransform(id: string, matrix: number[], editor: PhotogrammetryTransform): Promise<void> {
    if (!Array.isArray(matrix) || matrix.length !== 16 || matrix.some(value => !Number.isFinite(value)))
      throw new Error('摄影位置矩阵必须包含 16 个有限数值。');
    const savedMatrix = [...matrix];
    const savedEditor = validatePhotogrammetryTransform(editor, Matrix4.fromArray(savedMatrix));
    if (this.photogrammetryCommits.has(id)) throw new Error('摄影位置正在保存，请稍候。');
    const contextKey = this.hooks.getPhotogrammetryContextKey ?? this.hooks.getContextKey;
    const context = contextKey?.();
    const source = this.hooks.getImports().find(item => item.id === id && item.kind === '3D Tiles')?.resource;
    const checkCurrent = () => {
      const record = this.records.get(id);
      const item = this.hooks.getImports().find(candidate => candidate.id === id && candidate.kind === '3D Tiles');
      if (context !== contextKey?.()) throw new DOMException('项目或账号或编辑权限已变化，未应用旧位置保存结果；请重新加载核验原资料。', 'AbortError');
      if (!record || record.kind !== '3D Tiles' || this.deleted.has(id) || this.deleting.has(id)
        || this.unloading.has(id) || this.restoring.has(id) || !source || item?.resource !== source
        || (source as { isDestroyed?: () => boolean }).isDestroyed?.())
        throw new DOMException('摄影已卸载、删除或重新加载，未应用旧位置保存结果。', 'AbortError');
      if (this.hooks.canReadRecord?.(record) === false || this.hooks.canEditPhotogrammetry?.(record) !== true)
        throw new Error('当前账号没有摄影位置编辑权限。');
    };
    checkCurrent();
    this.photogrammetryCommits.add(id);
    try { this.render(); } catch (error) { this.photogrammetryCommits.delete(id); throw error; }
    const task = this.flushTail.catch(() => undefined).then(async () => {
      checkCurrent();
      await this.writeUpdates();
      checkCurrent();
      if (this.updates.has(id)) throw new Error(this.failures.get(id) || '摄影已有更改尚未保存，请先重试原更改。');
      const matchesSaved = (record: LibraryRecord) => {
        if (record?.id !== id || record.kind !== '3D Tiles' || !Array.isArray(record.settings?.matrix)
          || record.settings.matrix.length !== 16 || record.settings.matrix.some((value, index) => value !== savedMatrix[index]))
          throw new Error('摄影位置保存响应不完整，请重新读取资料核验。');
        const confirmed = validatePhotogrammetryTransform(record.settings.photogrammetryEditor, Matrix4.fromArray(record.settings.matrix));
        if (JSON.stringify(confirmed) !== JSON.stringify(savedEditor)) throw new Error('摄影位置编辑参数未完整保存，请重新读取资料核验。');
      };
      const path = '/records/' + encodeURIComponent(id);
      let record: LibraryRecord;
      try {
        const patch = jsonRequest('PATCH', {
          settings: { matrix: savedMatrix, photogrammetryEditor: savedEditor },
        });
        record = await libraryRequest<LibraryRecord>(path, { ...patch,
          headers: { ...patch.headers, ...this.actorHeaders() }, signal: AbortSignal.timeout(15_000) });
        checkCurrent(); matchesSaved(record);
      } catch (error) {
        checkCurrent();
        // A rejected request is final; a lost/invalid response may follow an
        // already durable write. Read back once, without replaying the PATCH.
        if (error instanceof LibraryRequestError && error.status >= 400 && error.status < 500) throw error;
        try {
          record = await libraryRequest<LibraryRecord>(path, { signal: AbortSignal.timeout(15_000) });
          checkCurrent(); matchesSaved(record);
        } catch (verificationError) {
          checkCurrent();
          throw new Error('摄影位置保存未确认，请重新加载核验或明确重试；未自动重发保存。' + this.message(verificationError), { cause: error });
        }
      }
      // A successful server write may finish after the user switches contexts.
      // Never replay that old response into another map or revive a deleted ID.
      checkCurrent();
      this.records.set(id, record); this.failures.delete(id);
    });
    // Later ordinary updates remain serialized, but do not inherit this explicit
    // save's rejection or get its transform inserted into their retry queue.
    this.flushTail = task.catch(() => undefined);
    try { await task; }
    catch (error) {
      try { checkCurrent(); this.failures.set(id, '摄影位置保存未确认：' + this.message(error)); }
      catch { /* Do not attach an old save error to a replacement or denied record. */ }
      throw error;
    } finally { this.photogrammetryCommits.delete(id); this.render(); }
  }
  private async writeUpdates(keepalive = false) {
    const batch = [...this.updates]; this.updates.clear();
    for (const [id, patch] of batch) {
      const context = this.updateContexts.get(patch) ?? this.editContext();
      if (!this.writable(id, context)) continue;
      this.pending++; this.render();
      try {
        const request = jsonRequest("PATCH", patch);
        const record = await libraryRequest<LibraryRecord>("/records/" + id, {
          ...request, headers: { ...request.headers, ...this.actorHeaders() }, keepalive
        });
        if (!this.writable(id, context)) continue;
        this.records.set(id, record);
        this.failures.delete(id);
      } catch (error) {
        if (!this.writable(id, context)) continue;
        this.failures.set(id, "更改未保存：" + this.message(error));
        const newer = this.updates.get(id);
        if (newer && this.updateContexts.get(newer) !== context) continue;
        if (error instanceof LibraryRequestError && error.status >= 400 && error.status < 500) {
          // Denials and conflicts require a fresh user decision, never a pagehide retry.
          this.updates.delete(id);
        } else {
          this.enqueue(id, { ...patch, ...newer, settings: { ...patch.settings, ...newer?.settings } }, context);
        }
      } finally { this.pending--; this.render(); }
    }
  }
  private captureView(): SceneView {
    const camera = this.hooks.viewer.camera;
    const v = (p: Cartesian3) => [p.x, p.y, p.z];
    return { position: v(camera.positionWC), direction: v(camera.directionWC), up: v(camera.upWC), basemap: this.hooks.getBasemap(), activeImageryId: this.activeImageryId, activeVideoId: this.activeVideoId };
  }
  saveView() {
    if (!this.viewReady || this.starting || this.restoring.size) return;
    window.clearTimeout(this.cameraTimer);
    // Capture before the delayed write. A CC video camera must never replace the
    // user's map view, while selecting/saving a video still persists its record ID.
    if (!this.presentationCamera && this.hooks.shouldSaveView?.() !== false) this.lastMapView = this.captureView();
    if (!this.lastMapView) return;
    const view: SceneView = { ...this.lastMapView, activeImageryId: this.activeImageryId, activeVideoId: this.activeVideoId };
    this.pendingView = { view, context: this.hooks.getContextKey?.() };
    this.cameraTimer = window.setTimeout(() => this.flushView(), 150);
  }
  private flushView() {
    window.clearTimeout(this.cameraTimer); this.cameraTimer = 0;
    const pending = this.pendingView; this.pendingView = undefined;
    if (!pending || pending.context !== this.hooks.getContextKey?.()) return;
    const sequence = ++this.viewSequence;
    const request = jsonRequest("PUT", pending.view);
    this.viewWriter ??= crypto.randomUUID();
    // pagehide cannot wait behind an earlier fetch. Sequence checks serialize publication on the server.
    void libraryRequest("/view", { ...request, keepalive: true,
      headers: { ...request.headers, ...this.actorHeaders(), "X-Cesium-View-Order": this.viewWriter + "." + sequence }
    }).catch(error => {
      if (sequence !== this.viewSequence || pending.context !== this.hooks.getContextKey?.()) return;
      this.error = "视角未保存：" + this.message(error); this.render();
    });
  }
  private async file(record: LibraryRecord, slot: string, signal?: AbortSignal) {
    const file = record.files[slot]; if (!file) throw new Error("缺少已保存的 " + slot + " 文件");
    const response = await fetch(file.url, { signal });
    if (!response.ok) throw new Error("保存文件无法读取（HTTP " + response.status + "）");
    const blob = await response.blob();
    const metadata = (record.settings.video?.fileMetadata as Record<string, { name?: string; size?: number; lastModified?: number; type?: string }> | undefined)?.[slot];
    if (metadata && (metadata.name !== file.name || metadata.size !== blob.size)) throw new Error("保存文件与融合方案的文件信息不一致，请保留资料并重新核验");
    const lastModified = typeof metadata?.lastModified === "number" && Number.isFinite(metadata.lastModified) ? metadata.lastModified : undefined;
    return new File([blob], file.name, { type: typeof metadata?.type === "string" ? metadata.type : blob.type, ...(lastModified === undefined ? {} : { lastModified }) });
  }
  private async readableRecord(id: string): Promise<LibraryRecord> {
    // A cached catalogue is not an authorization decision after an account switch.
    if (this.deleted.has(id) || this.deleting.has(id)) throw new Error("资料已删除或正在删除");
    const context = this.hooks.getContextKey?.();
    const record = await libraryRequest<LibraryRecord>("/records/" + encodeURIComponent(id));
    if (context !== this.hooks.getContextKey?.()) throw new DOMException('项目或账号已变化，已取消资料读取', 'AbortError');
    if (this.deleted.has(id) || this.deleting.has(id)) throw new Error("资料已删除或正在删除");
    if (this.hooks.canReadRecord?.(record) === false) throw new Error("当前账号没有此类资料权限，原方案已保留");
    this.records.set(record.id, record);
    return record;
  }
  private async videoOverlayDependencies(settings: SavedVideoOverlaySettings): Promise<void> {
    const ids = new Set(settings.selectedIds ?? []);
    if (settings.sceneReference) ids.add(settings.sceneReference.recordId);
    if (settings.occlusion?.enabled) ids.add(settings.occlusion.sourceId);
    const records: LibraryRecord[] = [];
    for (const id of ids) {
      let record: LibraryRecord;
      try { record = await this.readableRecord(id); }
      catch { throw new Error("融合方案引用的工程资料不可用或当前账号无权读取，原方案已保留"); }
      if (!["CAD", "Model", "3D Tiles"].includes(record.kind)) throw new Error("融合方案引用了不支持的工程资料，原方案已保留");
      records.push(record);
    }
    const priority = (kind: LibraryKind) => kind === "3D Tiles" ? 0 : kind === "Model" ? 1 : 2;
    for (const record of records.sort((a, b) => priority(a.kind) - priority(b.kind))) {
      if (!this.hooks.getImports().some(item => item.id === record.id)) await this.restore(record.id);
      if (!this.hooks.getImports().some(item => item.id === record.id) || this.hooks.canReadRecord?.(record) === false) {
        throw new Error("融合方案依赖的工程资料尚未恢复，原方案已保留，请在资料库重试");
      }
    }
  }
  private async restoreVideoOverlay(record: LibraryRecord, request: RestoreRequest, options: { asCopy?: boolean; name?: string } = {}): Promise<void> {
    const settings = structuredClone(record.settings.video) as unknown as SavedVideoOverlaySettings;
    await this.videoOverlayDependencies(settings);
    this.checkRestore(record, request);
    const files: Record<string, File> = {};
    for (const slot of Object.keys(record.files)) { this.checkRestore(record, request); files[slot] = await this.file(record, slot); }
    // Large video reads can outlive a permission change. Recheck before handing
    // already downloaded bytes and scene objects to the controller.
    const current = await this.readableRecord(record.id);
    if ((current.revision ?? 1) !== (record.revision ?? 1)) throw new Error("读取期间录像方案已变化，请重新打开。");
    await this.videoOverlayDependencies(settings);
    this.checkRestore(record, request);
    if (options.asCopy) {
      const name = options.name?.trim() || `${videoSchemeName(record).slice(0, 490)} · 副本`;
      if (name.length > 500) throw new Error("融合方案名称不能超过 500 个字符");
      (settings as SavedVideoOverlaySettings & { schemeName?: string }).schemeName = name;
    }
    await this.commitVideo(record, request, checkCurrent => this.hooks.restoreVideo(files, settings, options.asCopy ? undefined : record.id, checkCurrent));
    // A catalogue refresh does not advance the revision actually loaded by the editor.
    if (!options.asCopy) this.videoEditBase = { record, context: this.editContext() };
  }
  async openVideoOverlayScheme(id: string, options: { asCopy?: boolean; name?: string } = {}): Promise<void> {
    if (this.restoring.has(id) || this.deleting.has(id) || this.unloading.has(id)) throw new Error("方案正在打开、移出场景或删除，请稍候");
    const request = this.beginRestore('Drone Video');
    await this.ready;
    if (!this.restoreIsCurrent(request)) throw new DOMException('资料选择或项目已变化，已丢弃旧加载结果', 'AbortError');
    if (this.restoring.has(id) || this.deleting.has(id) || this.unloading.has(id)) throw new Error("方案正在打开、移出场景或删除，请稍候");
    this.restoring.add(id); this.render();
    try {
      const record = await this.readableRecord(id);
      this.checkRestore(record, request);
      if (record.kind !== "Drone Video" || record.settings.video?.mode !== "cc-overlay") throw new Error("该资料不是 CC 视频融合方案");
      await this.restoreVideoOverlay(record, request, options);
      if (!options.asCopy) this.activeVideoId = id;
      this.failures.delete(id);
    } catch (error) { if (this.restoreIsCurrent(request)) this.failures.set(id, this.message(error)); throw error; }
    finally { this.restoring.delete(id); this.render(); this.hooks.layersChanged(); this.saveView(); }
  }
  async restore(id: string) {
    if (this.unloading.has(id) || this.photogrammetryCommits?.has(id)) return;
    const inFlight = this.hooks.cadLoads?.get(id);
    if (inFlight) { await inFlight.settled; return; }
    let record = this.records.get(id);
    if (!record || this.restoring.has(id) || this.deleting.has(id)) return;
    if (this.hooks.canReadRecord?.(record) === false) { this.failures.set(id, "当前账号没有此类资料权限"); this.render(); return; }
    const existing = this.hooks.getImports().find(i => i.id === id);
    if (existing) {
      if (existing.boundingSphere) this.hooks.viewer.camera.flyToBoundingSphere(existing.boundingSphere);
      else if (existing.kind === "Model") this.hooks.viewer.camera.flyToBoundingSphere((existing.resource as Model).boundingSphere);
      else void this.hooks.viewer.flyTo(existing.resource as never);
      return;
    }
    this.restoring.add(id); this.render();
    const request = this.beginRestore(record.kind);
    const h = this.hooks; const s = record.settings;
    const cadLoad = record.kind === 'CAD' ? h.cadLoads.begin(id, record.name, record.visible) : undefined;
    let cleanup: (() => void) | undefined;
    try {
      if (record.kind === "3D Tiles") {
        const url = s.assetId ? await IonResource.fromAssetId(s.assetId) : s.url;
        this.checkRestore(record, request);
        if (!url) throw new Error("缺少倾斜摄影入口");
        const tiles = await Cesium3DTileset.fromUrl(url, {
          maximumScreenSpaceError: s.tiles?.maximumScreenSpaceError ?? 4,
          cacheBytes: 384 * 1024 * 1024, maximumCacheOverflowBytes: 192 * 1024 * 1024,
          dynamicScreenSpaceError: s.quality === "balanced", enableCollision: true,
        });
        cleanup = () => { if (!h.viewer.scene.primitives.remove(tiles) && !tiles.isDestroyed()) tiles.destroy(); };
        this.checkRestore(record, request);
        if (s.matrix) tiles.modelMatrix = Matrix4.fromArray(s.matrix);
        tiles.show = record.visible;
        h.viewer.scene.primitives.add(tiles);
        h.addImport(record.name, "3D Tiles", tiles, id, { visible: record.visible });
      } else if (record.kind === "Model") {
        const url = record.files.data?.url ?? record.files.source?.url;
        if (!url) throw new Error("缺少保存的 GLB");
        const model = await Model.fromGltfAsync({ url, modelMatrix: s.matrix ? Matrix4.fromArray(s.matrix) : Matrix4.clone(Matrix4.IDENTITY), scale: s.scale ?? 1, minimumPixelSize: 0, id: { engineeringModelId: id } });
        cleanup = () => { if (!h.viewer.scene.primitives.remove(model) && !model.isDestroyed()) model.destroy(); };
        this.checkRestore(record, request);
        // Model.update still processes loaders and emits readyEvent while hidden.
        // Keep the candidate out of view until its final access check and publication.
        model.show = false; h.viewer.scene.primitives.add(model);
        await h.waitForModelReady(model, 30_000);
        this.checkRestore(record, request);
        applyModelAppearance(model, s.appearance);
        model.show = record.visible;
        h.addImport(record.name, "Model", model, id, { visible: record.visible }); h.modelEditor.add(id, record.name, model, s.editor);
      } else if (record.kind === "CAD") {
        if (!s.coordinates) throw new Error("CAD 坐标参数缺失");
        const file = await this.file(record, "data", cadLoad!.signal);
        this.checkRestore(record, request);
        const imported = await readCadImportInWorker(file, message => cadLoad!.progress(message), cadLoad!.signal);
        this.checkRestore(record, request);
        cadLoad!.check();
        cadLoad!.progress('正在恢复 CAD 图形…');
        const displayMode = s.displayMode ?? "absolute";
        const loaded = h.getImports();
        if (displayMode === "model" && !loaded.some(i => i.kind === "3D Tiles" || i.kind === "Model")) throw new Error("依附的模型尚未恢复；加载模型后可重试此图纸");
        if (displayMode === "model" && !loaded.some(i => i.kind === "3D Tiles")) {
          const data = await loadCadImport(imported, s.coordinates, displayMode,
            (done, total) => cadLoad!.progress(`正在恢复 CAD… ${Math.round(done / total * 100)}%`),
            async created => {
              this.checkRestore(record!, request);
              cleanup = () => { h.viewer.dataSources.remove(created, true); };
              cadLoad!.attach(created, cleanup); await h.viewer.dataSources.add(created); cadLoad!.check();
              this.checkRestore(record!, request);
            }, cadLoad!.signal);
          await clampCadToScene(data, h.viewer.scene, { signal: cadLoad!.signal, objectsToExclude: getCadModelSamplingExclusions(loaded) });
          this.checkRestore(record, request);
          useSampledCadHeights(data);
          cadLoad!.commit(() => h.addImport(record!.name, "CAD", data, id, { representation: "dataSource", boundingSphere: getCadBoundingSphere(data), visible: cadLoad!.visible }));
        } else {
          const result = await loadCadPrimitiveCollection(imported, s.coordinates, { displayMode, scene: h.viewer.scene,
            signal: cadLoad!.signal, isRenderActive: () => h.viewer.useDefaultRenderLoop,
            onProgress: (done, total) => cadLoad!.progress(`正在恢复 CAD… ${Math.round(done / total * 100)}%`), beforePopulate: collection => {
            this.checkRestore(record!, request);
            cleanup = () => { const removed = h.viewer.scene.primitives.remove(collection); if (!removed && !collection.isDestroyed()) collection.destroy(); };
            cadLoad!.attach(collection, cleanup); h.viewer.scene.primitives.add(collection);
          } });
          this.checkRestore(record, request);
          cadLoad!.commit(() => h.addImport(record!.name, "CAD", result.collection, id, { representation: "primitive", boundingSphere: result.boundingSphere, visible: cadLoad!.visible }));
        }
      } else if (record.kind === "GIS") {
        const file = await this.file(record, "source");
        this.checkRestore(record, request);
        const extension = file.name.split(".").pop()?.toLowerCase();
        let data;
        if (extension === "kml" || extension === "kmz") data = await KmlDataSource.load(file, { camera: h.viewer.scene.camera, canvas: h.viewer.scene.canvas, clampToGround: true });
        else if (extension === "czml") data = await CzmlDataSource.load(JSON.parse(await file.text()));
        else data = await GeoJsonDataSource.load(JSON.parse(await file.text()), { clampToGround: true, stroke: Color.fromCssColorString("#f9d65c"), fill: Color.fromCssColorString("#f9d65c").withAlpha(0.25), strokeWidth: 3 });
        cleanup = () => {
          if (!h.viewer.dataSources.remove(data, true)) {
            const candidate = data as { destroy?: () => void; isDestroyed?: () => boolean };
            if (candidate.destroy && !candidate.isDestroyed?.()) candidate.destroy();
          }
        };
        this.checkRestore(record, request);
        data.show = false;
        await h.viewer.dataSources.add(data);
        this.checkRestore(record, request);
        data.show = record.visible;
        h.addImport(record.name, "GIS", data, id, { visible: record.visible }); void h.cacheGisBoundingSphere(id, data);
      } else if (record.kind === "Imagery") {
        let result: LocalImageryResult;
        if (s.imageryUrl) {
          const provider = new UrlTemplateImageryProvider({ url: s.imageryUrl, maximumLevel: 23, credit: record.name });
          result = { provider, name: record.name, rectangle: provider.rectangle, details: "已保存的影像服务", dispose: () => undefined };
        } else {
          if (!s.bounds) throw new Error("本地影像范围缺失");
          const file = await this.file(record, "source");
          this.checkRestore(record, request);
          result = await loadLocalImagery(file, s.bounds);
        }
        cleanup = () => result.dispose();
        this.checkRestore(record, request);
        h.replaceImagery(result); this.activeImageryId = id;
        cleanup = undefined;
        const select = document.querySelector<HTMLSelectElement>("#basemap"); if (select) select.value = "local";
      } else if (record.kind === "Drone Video") {
        record = await this.readableRecord(id);
        this.checkRestore(record, request);
        if (record.settings.video?.mode === "cc-overlay") await this.restoreVideoOverlay(record, request);
        else {
          const files: Record<string, File> = {};
          for (const slot of Object.keys(record.files)) { this.checkRestore(record, request); files[slot] = await this.file(record, slot); }
          const restoredRecord = record;
          await this.commitVideo(record, request, checkCurrent => h.restoreVideo(files, restoredRecord.settings.video as unknown as SavedReplaySettings, restoredRecord.id, checkCurrent));
        }
        this.activeVideoId = id;
      }
      const item = h.getImports().find(i => i.id === id); if (item) item.visible = cadLoad?.visible ?? record.visible;
      this.failures.delete(id); h.viewer.scene.requestRender();
    } catch (error) {
      const partial = h.getImports().find(i => i.id === id);
      if (partial) h.removeImport(partial); else if (!cadLoad) cleanup?.();
      if (this.restoreIsCurrent(request)) this.failures.set(id, this.message(error));
    } finally { cadLoad?.fail(); this.restoring.delete(id); this.render(); this.hooks.layersChanged(); if (!this.starting) this.saveView(); }
  }
  projectionModelRecord(id: string) {
    const record = this.records.get(id);
    return record ? { id: record.id, updatedAt: record.updatedAt, files: structuredClone(record.files), savedSettings: structuredClone(record.settings) } : null;
  }

  async updateVideoControls(controls: Record<string, string | boolean>, calibrationSessions?: SavedReplaySettings["calibrationSessions"], requireSaved = false) {
    const record = this.records.get(this.activeVideoId);
    if (!record || record.kind !== "Drone Video" || record.settings.video?.mode === "cc-overlay") {
      if (requireSaved) throw new Error("视频尚未保存到资料库，请先完成加载保存再记录校准");
      return;
    }
    // Carry controls and complete history in the same update: rapid edits cannot drop a newly recorded session.
    this.queueUpdate(record.id, { settings: { video: { ...record.settings.video, controls,
      ...(calibrationSessions === undefined ? {} : { calibrationSessions }) } } });
    if (requireSaved) {
      await this.flush();
      if (this.failures.has(record.id)) throw new Error(this.failures.get(record.id));
    }
  }

  async updateVideoOverlaySettings(id: string, settings: SavedVideoOverlaySettings, pos?: File): Promise<void> {
    const edit = this.videoEditBase?.record.id === id ? this.videoEditBase : undefined;
    const record = edit?.record ?? this.records.get(id);
    if (!record || record.kind !== "Drone Video" || record.settings.video?.mode !== "cc-overlay") throw new Error("找不到对应的 CC 融合录像，请重新保存录像");
    if (this.restoring.has(id) || this.deleting.has(id)) throw new Error("录像正在恢复或删除，请稍后保存");
    const context = edit?.context ?? this.editContext();
    const check = () => {
      if (!this.writable(id, context)) throw new Error("录像已移除或项目、账号、编辑权限已变化，方案草稿已保留。");
    };
    check();
    const video = structuredClone(settings);
    const metadata = (record.settings.video.fileMetadata as Record<string, { name: string; size: number; lastModified: number }> | undefined)?.pos;
    const replace = pos && (!record.files.pos || !metadata || metadata.name !== pos.name || metadata.size !== pos.size || metadata.lastModified !== pos.lastModified);
    const path = "/records/" + encodeURIComponent(id);
    const commit = this.flush().then(async () => {
      check();
      const revision = record.revision ?? 1;
      const headers = { ...this.actorHeaders(), "If-Match": '"' + revision + '"' };
      let request: RequestInit;
      if (replace) {
        const form = new FormData();
        form.append("pos", pos, pos.name);
        form.append("settings", JSON.stringify({ video }));
        request = { method: "POST", headers, body: form };
      } else {
        const patch = jsonRequest("PATCH", { settings: { video } });
        request = { ...patch, headers: { ...patch.headers, ...headers } };
      }
      let saved: LibraryRecord;
      try {
        saved = await libraryRequest<LibraryRecord>(replace ? path + "/pos" : path, request);
      } catch (error) {
        check();
        if (error instanceof LibraryRequestError && error.status >= 400 && error.status < 500) throw error;
        // A lost success response must not cause another upload. Require the exact committed draft.
        saved = await libraryRequest<LibraryRecord>(path, { signal: AbortSignal.timeout(15_000) });
        if (saved.revision !== revision + 1 || JSON.stringify(saved.settings.video) !== JSON.stringify(video)
            || (replace && (!saved.files.pos || saved.files.pos.url === record.files.pos?.url))) throw error;
      }
      check();
      this.records.set(id, saved);
      this.videoEditBase = { record: saved, context };
      this.failures.delete(id);
    });
    this.flushTail = commit.catch(() => undefined);
    this.pending++; this.render();
    try { await commit; }
    catch (error) {
      if (this.writable(id, context)) this.failures.set(id, "方案未保存：" + this.message(error));
      throw error;
    } finally { this.pending--; this.render(); }
  }

  markVideo(id: string) {
    ++this.restoreSequences.video; this.activeVideoId = id;
    const record = this.records.get(id);
    if (record?.settings.video?.mode === "cc-overlay" && this.videoEditBase?.record.id !== id)
      this.videoEditBase = { record, context: this.editContext() };
    this.render(); this.saveView();
  }
  markImagery(id: string) { ++this.restoreSequences.imagery; this.activeImageryId = id; this.render(); this.saveView(); }
  /** Release this session's renderers only. Saved records, files and display preferences remain restorable. */
  async unload(id: string): Promise<boolean> {
    const target = this.records.get(id) ?? this.drafts.get(id);
    if (!target) return false;
    if (this.hooks.canReadRecord?.(target) === false) throw new Error('当前账号不能操作此资料。');
    if (this.unloading.has(id) || this.deleting.has(id) || this.photogrammetryCommits?.has(id)) return false;
    if (this.pending || this.drafts.has(id)) throw new Error('请先完成资料保存，再移出场景。');
    const loading = this.hooks.cadLoads?.get(id);
    const context = this.hooks.getContextKey?.();
    if (this.restoring.has(id) && !loading) throw new Error('资料正在载入，请稍候再移出场景。');
    this.unloading.add(id);
    try {
      if (loading) { loading.cancel(); await loading.settled; }
      if (context !== this.hooks.getContextKey?.() || this.hooks.canReadRecord?.(target) === false) throw new Error('项目或账号权限已变化，请重新选择资料。');
      const item = this.hooks.getImports().find(candidate => candidate.id === id);
      if (item) this.hooks.removeImport(item);
      if (this.activeVideoId === id) { this.hooks.clearVideo(); this.activeVideoId = ''; }
      if (this.activeImageryId === id) {
        this.hooks.setBasemap('street'); this.hooks.clearImagery?.(); this.activeImageryId = '';
        const select = document.querySelector<HTMLSelectElement>('#basemap'); if (select) select.value = 'street';
      }
      this.failures.delete(id);
      this.hooks.viewer.scene.requestRender(); this.saveView();
      return true;
    } finally {
      this.unloading.delete(id); this.render(); this.hooks.layersChanged();
    }
  }
  /** Roll back only the fresh CAD ID created by the current, failed import. */
  async discardNewCad(id: string): Promise<void> {
    const record = this.records.get(id);
    if (record?.kind !== 'CAD') return;
    try { await libraryRequest('/records/' + id, { method: 'DELETE' }); }
    catch (error) {
      if (error instanceof LibraryRequestError && error.deleted) {
        this.deleted.add(id); this.cleanupPending.set(id, { name: record.name, kind: 'CAD' });
        // This rollback runs inside the CAD load owner; do not await that owner's settled promise.
        this.records.delete(id); this.failures.delete(id); this.drafts.delete(id); this.updates.delete(id); this.render();
      }
      throw error;
    }
    this.deleted.add(id);
    this.records.delete(id); this.failures.delete(id); this.drafts.delete(id); this.updates.delete(id);
    this.render();
  }
  async delete(id: string, confirm = true, options: { throwOnFailure?: boolean } = {}): Promise<boolean> {
    // SceneDisplayPanel reserves false for explicit user cancellation. Legacy
    // library actions keep their boolean result and local notification.
    const blocked = (message: string) => {
      if (options.throwOnFailure) throw new Error(message);
      this.hooks.notify(message, true);
      return false;
    };
    if (this.deleting.has(id) || this.unloading.has(id) || this.photogrammetryCommits?.has(id)) {
      return options.throwOnFailure ? blocked("请等待当前资料操作完成后再删除") : false;
    }
    if (this.pending) return blocked("请等待当前资料保存完成后再删除");
    const draft = this.drafts.get(id);
    if (draft && !this.canUseDraft(draft)) return blocked("请在原工程使用原账号操作此草稿。");
    const target = this.records.get(id) ?? draft ?? this.cleanupPending.get(id);
    if (!target) return true;
    if (this.hooks.canReadRecord?.(target) === false) return blocked("当前账号没有此资料的删除权限");
    const { name, kind } = target;
    const context = this.editContext(), headers = this.actorHeaders();
    if (confirm && !window.confirm("删除资料“" + name + "”？\n将删除资料库记录、平台保存的文件副本及当前场景对象；关联该资料的内容可能无法再打开原件。电脑上最初选择的导入文件不受影响。\n若只需暂时移出画面，请使用场景目录中的“隐藏”。")) return false;
    const completeDisplayDeletion = this.hooks.prepareRecordDeletion?.(id);
    const unsaved = this.updates.get(id);
    this.deleting.add(id); this.updates.delete(id); this.pending++; this.render();
    try {
      const loading = this.hooks.cadLoads?.get(id);
      if (loading) { loading.cancel(); await loading.settled; }
      if (this.restoring.has(id)) throw new Error("请等待当前资料恢复完成后再删除");
      if (!this.owns(id)) return true;
      if (context !== this.editContext() || (draft && !this.canUseDraft(draft)) || this.hooks.canReadRecord?.(target) === false)
        throw new Error('项目或账号权限已变化，未删除资料。');
      await libraryRequest("/records/" + id, { method: "DELETE", headers });
      this.deleted.add(id);
      this.cleanupPending.set(id, { name, kind });
      this.detachDeleted(id);
      if (kind === "Drone Video") await this.hooks.removeVideoCache?.(id);
      this.cleanupPending.delete(id);
      this.error = ""; this.saveView(); return true;
    } catch (error) {
      if (error instanceof LibraryRequestError && error.deleted) this.deleted.add(id);
      if (this.deleted.has(id)) {
        this.cleanupPending.set(id, { name, kind }); this.detachDeleted(id);
        this.error = "场景及记录已删除，文件清理待完成，请在本机资料库重试删除：" + this.message(error);
      } else {
        if (unsaved) this.updates.set(id, unsaved);
        this.error = "删除未完成，资料保留：" + this.message(error);
      }
      return blocked(this.error);
    }
    finally {
      this.deleting.delete(id); this.pending--;
      // Library buttons and video-scheme controls bypass SceneDisplayPanel.removeItem.
      // A durable tombstone also counts when only file/cache cleanup needs a retry.
      if (this.deleted.has(id)) {
        try { completeDisplayDeletion?.(); }
        catch (error) { this.hooks.notify("资料已删除，但显示分组清理未完成：" + this.message(error), true); }
      }
      if (this.updates.has(id) && !this.updateTimer) this.updateTimer = window.setTimeout(() => { this.updateTimer = 0; void this.flush(); }, 120);
      this.render();
      this.hooks.layersChanged();
    }
  }
  private detachDeleted(id: string): void {
    this.records.delete(id); this.failures.delete(id); this.drafts.delete(id); this.updates.delete(id);
    const item = this.hooks.getImports().find(i => i.id === id); if (item) this.hooks.removeImport(item);
    if (this.activeVideoId === id) { this.hooks.clearVideo(); this.activeVideoId = ""; }
    if (this.activeImageryId === id) {
      this.hooks.setBasemap("street"); this.hooks.clearImagery?.(); this.activeImageryId = "";
      const select = document.querySelector<HTMLSelectElement>("#basemap"); if (select) select.value = "street";
    }
    this.saveView();
  }
  async clear() {
    if (this.busy) return this.hooks.notify("请等待资料保存或恢复完成", true);
    if (!window.confirm("删除全部已保存的工程资料？关闭软件不需要执行此操作。")) return;
    const context = this.editContext();
    for (const id of new Set([...this.records.keys(), ...this.drafts.keys(), ...this.cleanupPending.keys()])) {
      if (context !== this.editContext()) break;
      const draft = this.drafts.get(id);
      if (!draft || this.canUseDraft(draft)) await this.delete(id, false);
    }
    this.render();
  }
  render() {
    this.hooks.libraryChanged?.();
    const status = document.querySelector<HTMLElement>("#libraryStatus");
    const list = document.querySelector<HTMLElement>("#savedLibrary");
    if (!status || !list) return;
    const upload = [...this.saveProgress.values()].find(progress => progress.phase === "uploading");
    const saving = upload ? `录像正在后台保存${upload.total ? ` · ${Math.floor(upload.loaded / upload.total * 100)}%` : ""}；可切换模块，请保留浏览器页面` : "正在保存，请稍候…";
    status.textContent = this.error || (this.starting ? "正在恢复上次资料…" : this.pending || this.photogrammetryCommits?.size ? saving : this.failures.size ? "已保存到本机 · " + this.failures.size + " 项需展开重试" : this.updates.size ? saving : "已保存到本机 · 关闭后自动恢复");
    status.classList.toggle("error-text", Boolean(this.error || this.failures.size));
    list.replaceChildren();
    for (const id of new Set([...this.records.keys(), ...this.drafts.keys(), ...this.cleanupPending.keys()])) {
      const record = this.records.get(id); const draft = this.drafts.get(id);
      if (draft && !this.canUseDraft(draft)) continue;
      const cleanup = this.cleanupPending.get(id);
      if (this.hooks.canReadRecord?.(record ?? draft ?? cleanup!) === false) continue;
      const row = document.createElement("div"); row.className = "saved-record"; row.dataset.savedId = id;
      const title = document.createElement("span"); title.textContent = record ? videoSchemeName(record) : (draft ?? cleanup)!.name; title.title = title.textContent;
      const loading = this.hooks.cadLoads?.get(id);
      const detail = document.createElement("small");
      const loaded = this.hooks.getImports().some(item => item.id === id) || this.activeVideoId === id || this.activeImageryId === id;
      detail.textContent = cleanup ? "已删除 · 本地文件清理待完成" : loading?.status ?? (this.restoring.has(id) ? "载入中…" : this.failures.get(id) ?? (record ? record.kind + " · 已保存 · " + (loaded ? "已载入" : "未载入") : "等待保存"));
      const retry = document.createElement("button"); retry.textContent = loading ? "取消加载" : draft ? "重试保存" : this.failures.has(id) ? "重试" : record?.kind === "Imagery" || record?.kind === "Drone Video" ? "使用" : loaded ? "定位" : "载入场景";
      retry.disabled = loading ? loading.signal.aborted : this.pending > 0 || this.restoring.has(id) || this.deleting.has(id) || this.unloading.has(id) || Boolean(this.photogrammetryCommits?.has(id));
      retry.addEventListener("click", () => {
        if (loading) loading.cancel();
        else if (draft) void this.save(draft.id, draft.name, draft.kind, draft.settings, draft.files, draft.copy).then(() => this.restore(id)).catch(e => this.hooks.notify(this.message(e), true));
        else if (this.updates.has(id)) void this.flush();
        else void this.restore(id);
      });
      if (cleanup) retry.hidden = true;
      const remove = document.createElement("button"); remove.textContent = "删除资料"; remove.disabled = this.pending > 0 || this.deleting.has(id) || this.unloading.has(id) || Boolean(this.photogrammetryCommits?.has(id)) || (this.restoring.has(id) && !loading);
      if (cleanup) remove.textContent = "重试删除";
      remove.addEventListener("click", () => void this.delete(id));
      row.append(title, detail, retry, remove);
      const source = record?.files.source;
      if (source) { const link = document.createElement("a"); link.href = source.url; link.download = source.name; link.textContent = "下载原文件"; row.append(link); }
      list.append(row);
    }
    if (!list.childElementCount) { const empty = document.createElement("p"); empty.textContent = "导入的资料会自动保存在这里"; list.append(empty); }
    const clear = document.querySelector<HTMLButtonElement>("#clearAll"); if (clear) clear.disabled = this.busy;
  }
}

