import {
  Cartesian2, Cartesian3, Cartographic, ClassificationType, Color, CustomDataSource, EllipsoidTerrainProvider,
  Entity, type EntityCollection, HeadingPitchRange, HeadingPitchRoll, HeightReference, HorizontalOrigin, LabelStyle, Math as CesiumMath, Matrix4,
  PolygonHierarchy, PolylineOutlineMaterialProperty, ScreenSpaceEventHandler, ScreenSpaceEventType,
  Transforms, VerticalOrigin, type Viewer,
} from 'cesium';
import { loadMachineryAsset, type LoadedMachineryAsset } from './machinery/index';
import { readMachineryState, type MachineryPlacementPick, type MachineryState } from './machineryScene';
import {
  intersectPolygons, pointInPolygon, projectWgs84ToLocal,
  polygonArea, unprojectLocalToWgs84, type Point2, type FallEnvelope,
} from './railSafetyGeometry';
import { RailSafetyComputation } from './railSafetyComputation';
import { assessMachineryConstruction, computeMachineryWorkRange, transformAttachedRange, type RailSafetyConstructionAssessment, type RailSafetyWorkRange } from './railSafetyMachineryRanges';
import {
  RAIL_SAFETY_MAX_VERTICES, type RailSafetyDefinition, type RailSafetyMachine,
  type RailSafetyPosition, type RailSafetyPositioningResult, type RailSafetyRecord,
} from './railSafetyTypes';
import { validateRailSafetyDefinition, validateRailSafetyPolygon } from './railSafetyValidation';
import {
  DEFAULT_RAIL_SAFETY_DISPLAY, normalizeRailSafetyDisplay,
  type RailSafetyAreaDisplay, type RailSafetyDisplaySettings, type RailSafetyRangeColors,
} from './railSafetyDisplay';
import { alarmContent, alarmRipple, MachineAlarmCards } from './railSafetyAlarmGraphics';
import { createRailSafetyEffectMaterial, isRailSafetyEffectMaterialAnimated, RailSafetyEffectRenderLoop } from './railSafetyEffects';
import { RailSafetyFallDemo, type RailSafetyFallDemoInput, type RailSafetyFallDemoPatch, type RailSafetyFallDemoSnapshot } from './railSafetyFallDemo';

export type RailSafetyPick = MachineryPlacementPick;
export type RailSafetyPickProgress = {
  kind: 'point' | 'polygon'; points: RailSafetyPick[]; source?: RailSafetyPick['source']; message?: string;
};
export type RailSafetyMachineResult = RailSafetyConstructionAssessment & {
  resourceId: string; resourceName: string; recordId?: string;
  status: 'unknown' | 'overlap' | 'touching' | 'clear'; label: string; message: string;
  draft: boolean; maxDistanceMeters?: number; nearestDistanceMeters?: number;
  supportSource?: string; warnings: string[]; workRangeSource?: RailSafetyWorkRange['source']; workRadiusMeters?: number;
  limits: Array<{ id: string; name: string; limitType?: 'equipment' | 'line'; workStatus?: 'unknown' | 'overlap' | 'touching' | 'clear'; status: 'unknown' | 'overlap' | 'touching' | 'clear'; distanceMeters?: number; message?: string }>;
  guards: Array<{ id: string; name: string; containsStation: boolean; known: boolean; message?: string }>;
  signature: string;
};
type Resource = { id: string; name: string; projectId?: string; revision?: number; kind?: unknown; status?: string; machinery?: unknown };
export type RailSafetySceneContext = {
  projectId: string; records: readonly RailSafetyRecord[]; resources: readonly Resource[];
  active: boolean; canView: boolean; sessionKey?: string; actorId?: string;
};
export type RailSafetySceneOptions = {
  /** Runtime model entities are the authority for displaying their alarm annotations. */
  machineryEntities?: EntityCollection;
  /** Host picker must exclude overlays and return a labelled surface source. */
  pickPosition?: (position: Cartesian2) => RailSafetyPick | undefined;
  onResults?: (results: RailSafetyMachineResult[]) => void;
  onPickProgress?: (progress: RailSafetyPickProgress) => void;
  onPickingChange?: (picking: boolean) => void;
  onSelect?: (kind: 'machine' | 'guard' | 'limit', id: string) => void;
  onFallDemoChange?: (snapshot: RailSafetyFallDemoSnapshot) => void;
};
export type RailSafetyGuardPositionState = { guardId: string; result: RailSafetyPositioningResult };
export type RailSafetyDisplayObjectKind = 'personnel' | 'responsibility' | 'workArea' | 'limit' | 'envelope' | 'machineWorkRange' | 'machineActivity' | 'constructionZone';
export type RailSafetyDisplayObject = { key: string; kind: RailSafetyDisplayObjectKind; id: string; name: string; visible: boolean };
type Draft = { id: string; name: string; taskId?: string; definition: RailSafetyDefinition };
type Entry = Draft & { revision?: number; deleted?: boolean; definitionError?: string };
type Envelope = FallEnvelope;
type MachineVisual = { resourceId: string; envelope: Envelope; workRange?: RailSafetyWorkRange; fallRangeSource?: string; intersections: Array<{ limitId: string; polygons: Point2[][] }>; touchingLimitIds: string[] };
type Picking = {
  kind: 'point' | 'polygon'; points: RailSafetyPick[];
  pointCallback?: (point: RailSafetyPick) => void; polygonCallback?: (points: RailSafetyPick[]) => void;
};
const PREFIX = 'rail-safety:';
const BLUE = Color.fromCssColorString('#39bfff');
const PURPLE = Color.fromCssColorString('#c78bff');
const ORANGE = Color.fromCssColorString('#ffae39');
const RED = Color.fromCssColorString('#ff3c50');
const GREEN = Color.fromCssColorString('#45e99b');
// Billboard tint colours the 9px white centre while leaving the 1px black outline intact.
const farthestPointImage = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11"><circle cx="5.5" cy="5.5" r="5.5" fill="black"/><circle cx="5.5" cy="5.5" r="4.5" fill="white"/></svg>');
const clone = <T>(value: T): T => structuredClone(value);
const signatureOf = (text: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16).padStart(8, '0');
};
const positionValid = (p: RailSafetyPosition | undefined): p is RailSafetyPosition => !!p
  && [p.longitude, p.latitude, p.height].every(Number.isFinite)
  && Math.abs(p.longitude) <= 180 && Math.abs(p.latitude) <= 90;
const world = (p: RailSafetyPosition, lift = 0): Cartesian3 => Cartesian3.fromDegrees(p.longitude, p.latitude, p.height + lift);
const errorText = (error: unknown) => error instanceof Error ? error.message : '空间参数无效';

/** Rendering only: dense convex rings create nearly coincident ground-classification volumes.
 * Ordered Douglas–Peucker retains source vertices within 5 cm in the local horizontal plane.
 * Concave/small rings and narrow intersections keep the complete ring; assessments never use this helper.
 */
export function simplifyRailSafetyDisplayRing(positions: RailSafetyPosition[]): RailSafetyPosition[] {
  if (positions.length <= 32) return positions;
  let points: Point2[];
  try { points = positions.map(p => projectWgs84ToLocal(p, positions[0])); }
  catch { return positions; }
  const area = polygonArea(points), sign = Math.sign(area);
  if (Math.abs(area) < 0.01 || points.some((p, i) => {
    const a = points[(i + points.length - 1) % points.length], b = points[(i + 1) % points.length];
    return sign * ((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) < -1e-8;
  })) return positions;
  const distanceSquared = (p: Point2, a: Point2, b: Point2) => {
    const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
    return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
  };
  let opposite = 1;
  for (let i = 2; i < points.length; i++) {
    if (distanceSquared(points[i], points[0], points[0]) > distanceSquared(points[opposite], points[0], points[0])) opposite = i;
  }
  const ring = [...points, points[0]], keep = new Set([0, opposite, points.length]);
  const pending: Array<[number, number]> = [[0, opposite], [opposite, points.length]];
  while (pending.length) {
    const [start, end] = pending.pop()!;
    let max = 0.05 ** 2, index = -1;
    for (let i = start + 1; i < end; i++) {
      const distance = distanceSquared(ring[i], ring[start], ring[end]);
      if (distance > max) { max = distance; index = i; }
    }
    if (index >= 0) { keep.add(index); pending.push([start, index], [index, end]); }
  }
  const indexes = [...keep].filter(i => i < positions.length).sort((a, b) => a - b);
  const simplifiedArea = polygonArea(indexes.map(i => points[i]));
  // Convex source order prevents self-crossings; retain narrow risk pieces rather than collapsing their fill.
  if (indexes.length < 3 || simplifiedArea * area <= 0 || Math.abs(simplifiedArea / area) < 0.99) return positions;
  return indexes.map(i => positions[i]);
}

export { wrapRailSafetyAlarmText } from './railSafetyAlarmGraphics';

/** Shared-Viewer display and client-side screening. It never writes business events. */
export class RailSafetyScene {
  private readonly source = new CustomDataSource('铁路旁施工管控');
  private readonly assets = new Map<MachineryState['assetId'], Promise<LoadedMachineryAsset>>();
  private readonly abort = new AbortController();
  private readonly envelopes = new Map<string, { key: string; value: Envelope }>();
  private computation = new RailSafetyComputation();
  private readonly envelopeTasks = new Map<string, Promise<Envelope>>();
  private readonly fontTexts = new Set<string>();
  private readonly fontTasks = new Set<string>();
  private fontStylesheet?: Promise<void>;
  private readonly selectionHandler: ScreenSpaceEventHandler;
  private context: RailSafetySceneContext = { projectId: '', records: [], resources: [], active: false, canView: false };
  private draft?: Draft;
  private preview?: { id: string; state: MachineryState };
  /** Project-scoped, transient sensor poses shared with the mechanical display. */
  private readonly liveStates = new Map<string, MachineryState>();
  private selected?: { kind: 'machine' | 'guard' | 'limit'; id: string };
  private entries: Entry[] = [];
  private visuals: MachineVisual[] = [];
  private results: RailSafetyMachineResult[] = [];
  private readonly alarmResults = new Map<string, RailSafetyMachineResult>();
  private readonly pendingAlarmVisibility = new Set<string>();
  private readonly stopObservingMachinery?: () => void;
  private inputSignature = '';
  private signature = '';
  private generation = 0;
  private pending = 0;
  private readonly pendingResourceIds = new Set<string>();
  private computeTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private layers = { guards: true, limits: true, envelopes: true, workRanges: true, activityAreas: true, constructionZones: true };
  private display = normalizeRailSafetyDisplay(DEFAULT_RAIL_SAFETY_DISPLAY);
  private objectVisibility: Record<string, boolean> = {};
  private labelsVisible = true;
  private readonly fallDemo: RailSafetyFallDemo;
  private readonly effectRenderLoop: RailSafetyEffectRenderLoop;
  private readonly alarmCards = new MachineAlarmCards();
  private readonly reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  private fallDemoInputKey?: string;
  private fallDemoVisualKey = '';
  private guardPositions: RailSafetyGuardPositionState[] = [];
  private guardPositionsVisualKey = '';
  private pickHandler?: ScreenSpaceEventHandler;
  private pickAbort?: AbortController;
  private picking?: Picking;
  private previousCursor?: string;

  constructor(private readonly viewer: Viewer, private readonly options: RailSafetySceneOptions = {}) {
    this.effectRenderLoop = new RailSafetyEffectRenderLoop({ requestRender: () => this.requestRender() });
    this.reducedMotion?.addEventListener('change', () => this.render(), { signal: this.abort.signal });
    this.fallDemo = new RailSafetyFallDemo(viewer, { loadAsset: id => this.loadAsset(id), onChange: snapshot => {
      const key = JSON.stringify([snapshot.active, snapshot.resourceId, snapshot.projectionReady, snapshot.projectionError]);
      if (key !== this.fallDemoVisualKey) { this.fallDemoVisualKey = key; this.render(); }
      this.options.onFallDemoChange?.(snapshot);
    },
      labelFont: text => this.ensureLabelFont(text) ? '13px "Noto Sans SC", "Microsoft YaHei", sans-serif' : '13px "Microsoft YaHei", sans-serif' });
    void Promise.resolve(viewer.dataSources.add(this.source)).then(() => {
      if (this.disposed && !viewer.isDestroyed()) viewer.dataSources.remove(this.source, true);
    });
    this.source.show = false;
    this.stopObservingMachinery = options.machineryEntities?.collectionChanged.addEventListener((_source, added, removed, changed) => {
      if (!this.alarmResults.size) return;
      const queued = this.pendingAlarmVisibility.size > 0;
      for (const group of [added, removed, changed]) {
        for (const entity of group) {
          if (!entity.id.startsWith('machinery:')) continue;
          const id = entity.id.slice('machinery:'.length);
          if (this.alarmResults.has(id) && this.isAlarmModelVisible(id) !== this.renderedEntityIds.has(`${PREFIX}machine:${id}:alarm`)) {
            this.pendingAlarmVisibility.add(id);
          }
        }
      }
      // Model loads and temporary pick passes can toggle several properties in one turn.
      if (!queued && this.pendingAlarmVisibility.size) queueMicrotask(() => this.syncMachineAlarmVisibility());
    });
    this.selectionHandler = new ScreenSpaceEventHandler(viewer.canvas);
    this.selectionHandler.setInputAction((event: { position: Cartesian2 }) => {
      if (this.disposed || this.picking || !this.context.active || !this.context.canView) return;
      const picked = viewer.scene.pick(event.position) as { id?: Entity } | undefined;
      const id = picked?.id?.id;
      if (typeof id !== 'string') return;
      const entity = this.source.entities.getById(id);
      const metadata = entity && this.entitySelection.get(entity.id);
      if (metadata) { this.setSelected(metadata.kind, metadata.id); this.options.onSelect?.(metadata.kind, metadata.id); }
    }, ScreenSpaceEventType.LEFT_CLICK);
  }

  private readonly entitySelection = new Map<string, { kind: 'machine' | 'guard' | 'limit'; id: string }>();
  private readonly renderedEntityIds = new Set<string>();

  setContext(context: RailSafetySceneContext): void {
    if (this.disposed) return;
    const identityChanged = context.projectId !== this.context.projectId || context.sessionKey !== this.context.sessionKey
      || context.actorId !== this.context.actorId || context.canView !== this.context.canView;
    if (identityChanged || context.active !== this.context.active) {
      this.stopFallDemo(); this.guardPositions = []; this.guardPositionsVisualKey = '';
      this.cancelPicking(); this.draft = undefined; this.preview = undefined; this.liveStates.clear();
      this.computation.dispose(); this.computation = new RailSafetyComputation(); this.envelopeTasks.clear();
      if (identityChanged) { this.selected = undefined; this.envelopes.clear(); this.objectVisibility = {}; this.labelsVisible = true; }
    }
    const previousRecords = this.context.records;
    this.context = { ...context,
      records: clone(context.records.filter(r => r.projectId === context.projectId)),
      resources: clone(context.resources.filter(r => !r.projectId || r.projectId === context.projectId)),
    };
    for (const [id, live] of this.liveStates) {
      const resource = this.context.resources.find(r => r.id === id && r.status !== 'deleted');
      const saved = readMachineryState(resource?.machinery);
      if (!saved || live.assetId !== saved.assetId || live.assetVersion !== saved.assetVersion) this.liveStates.delete(id);
    }
    const positionCount = this.guardPositions.length;
    this.guardPositions = this.guardPositions.filter(({ guardId }) => {
      const before = previousRecords.find(r => r.id === guardId), after = this.context.records.find(r => r.id === guardId);
      return after?.status !== 'deleted' && after?.definition.kind === 'guard' && before?.definition.kind === 'guard'
        && JSON.stringify(before.definition.workArea) === JSON.stringify(after.definition.workArea);
    });
    if (this.guardPositions.length !== positionCount) this.guardPositionsVisualKey = '';
    this.invalidateFallDemo();
    this.source.show = context.active && context.canView;
    this.reconcile();
  }

  setDraft(draft: Draft | undefined): void {
    if (this.disposed) return;
    this.draft = draft ? clone(draft) : undefined;
    this.invalidateFallDemo();
    this.reconcile(draft ? 100 : 0);
  }

  setMachineryPreview(id: string, state?: MachineryState): void {
    if (this.disposed) return;
    // A preview is valid only for an authorized resource already present in this context.
    if (!this.context.resources.some(r => r.id === id)) return;
    if (!state) { if (this.preview?.id === id) this.preview = undefined; }
    else this.preview = { id, state: clone(state) };
    this.invalidateFallDemo();
    this.reconcile(state ? 150 : 0);
  }

  /** Replace live sensor poses without modifying records. Preview > live > saved.
   * A changed pose invalidates the old fall demonstration immediately; restarting
   * it obtains the same new pose used for the influence envelope. */
  setLiveStates(states: ReadonlyMap<string, MachineryState>): void {
    if (this.disposed) return;
    const next = new Map<string, MachineryState>();
    if (this.context.active && this.context.canView) for (const [id, value] of states) {
      const resource = this.context.resources.find(r => r.id === id && r.status !== 'deleted');
      const saved = readMachineryState(resource?.machinery), state = readMachineryState(value);
      if (saved && state && state.assetId === saved.assetId && state.assetVersion === saved.assetVersion) next.set(id, state);
    }
    if (next.size === this.liveStates.size && [...next].every(([id, state]) => JSON.stringify(state) === JSON.stringify(this.liveStates.get(id)))) return;
    const changed = new Set([...new Set([...next.keys(), ...this.liveStates.keys()])].filter(id => id !== this.preview?.id
      && JSON.stringify(next.get(id) ?? readMachineryState(this.context.resources.find(r => r.id === id)?.machinery)) !== JSON.stringify(this.stateFor(id))));
    this.liveStates.clear();
    for (const [id, state] of next) this.liveStates.set(id, state);
    this.invalidateFallDemo();
    this.reconcile(0, changed);
  }

  /** Live poses have no persisted resource revision and cannot back a saved risk snapshot. */
  hasLiveState(resourceId: string): boolean { return this.liveStates.has(resourceId); }

  setSelected(kind: 'machine' | 'guard' | 'limit', id: string): void {
    if (this.disposed) return;
    const entry = this.entries.find(e => e.id === id);
    if (kind === 'machine' && entry?.definition.kind === 'machine') id = entry.definition.resourceId;
    const demoId = this.fallDemo.getSnapshot().resourceId;
    if (demoId && (kind !== 'machine' || id !== demoId)) this.stopFallDemo();
    this.selected = { kind, id }; this.reconcile(); this.render();
  }

  /** Display-only switches never alter selected limits or any assessment result. */
  setLayers(layers: Partial<typeof this.layers>): void {
    this.layers = { ...this.layers, ...layers }; this.render();
  }

  /** Appearance never participates in assessment inputs, geometry caches or business records. */
  setDisplay(settings: RailSafetyDisplaySettings): void {
    if (this.disposed) return;
    const display = normalizeRailSafetyDisplay(settings);
    if (JSON.stringify(display) === JSON.stringify(this.display)) return;
    this.display = display; this.render();
  }

  /** Catalogue keys identify display leaves, independently of business records and layer switches. */
  getDisplayObjects(): RailSafetyDisplayObject[] {
    if (this.disposed || !this.context.active || !this.context.canView) return [];
    const objects = new Map<string, RailSafetyDisplayObject>();
    const add = (kind: RailSafetyDisplayObjectKind, id: string, name: string) => {
      const key = `rail:${kind}:${id}`;
      objects.set(key, { key, kind, id, name, visible: this.objectVisibility[key] !== false });
    };
    for (const entry of this.entries) {
      if (entry.deleted) continue;
      if (entry.definition.kind === 'guard') {
        add('personnel', entry.id, entry.name);
        add('responsibility', entry.id, `${entry.name} · 防护责任区`);
        const saved = this.context.records.find(record => record.id === entry.id && record.definition.kind === 'guard');
        if (entry.definition.workArea || saved?.definition.kind === 'guard' && saved.definition.workArea) add('workArea', entry.id, `${entry.name} · 人员工作区`);
      } else if (entry.definition.kind === 'limit') add('limit', entry.id, entry.name);
    }
    for (const result of this.results) {
      add('envelope', result.resourceId, `${result.resourceName} · 倾覆影响区`);
      add('machineWorkRange', result.resourceId, `${result.resourceName} · 机械工作范围`);
      const definition = this.entries.find(entry => !entry.deleted && entry.definition.kind === 'machine' && entry.definition.resourceId === result.resourceId)?.definition;
      if (definition?.kind !== 'machine') continue;
      if (definition.activityPolygon) add('machineActivity', result.resourceId, `${result.resourceName} · 机械活动范围`);
      for (const zone of definition.constructionZones ?? []) add('constructionZone', `${result.resourceId}:${zone.id}`, `${result.resourceName} · ${zone.name}`);
    }
    return [...objects.values()];
  }

  setObjectVisibility(kind: RailSafetyDisplayObjectKind, id: string, visible: boolean): void {
    this.setDisplayVisibility({ ...this.objectVisibility, [`rail:${kind}:${id}`]: visible }, this.labelsVisible);
  }

  setLabelsVisible(visible: boolean): void { this.setDisplayVisibility(this.objectVisibility, visible); }

  /** Replaces the display manager's preferences in one render, including objects created later. */
  setDisplayVisibility(overrides: Record<string, boolean>, labelsVisible: boolean): void {
    if (this.disposed) return;
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(overrides)) {
      if (/^rail:(personnel|responsibility|workArea|limit|envelope|machineWorkRange|machineActivity|constructionZone):.+$/.test(key) && typeof value === 'boolean') next[key] = value;
    }
    if (JSON.stringify(next) === JSON.stringify(this.objectVisibility) && labelsVisible === this.labelsVisible) return;
    this.objectVisibility = next; this.labelsVisible = labelsVisible; this.render();
  }

  async startFallDemo(resourceId: string): Promise<boolean> {
    if (this.disposed || !this.context.canView || !this.context.active) return false;
    const input = this.fallDemoInput(resourceId);
    if (!input) { this.fallDemo.reject('请选择当前项目中参数完整的机械，先完成有效的支承配置'); return false; }
    this.fallDemoInputKey = JSON.stringify(input);
    return this.fallDemo.start(input);
  }

  setFallDemo(patch: RailSafetyFallDemoPatch): void { if (!this.disposed) this.fallDemo.set(patch); }
  resetFallDemo(): void { if (!this.disposed) this.fallDemo.reset(); }
  stopFallDemo(): void { this.fallDemoInputKey = undefined; this.fallDemo.stop(); }
  getFallDemoInput(): RailSafetyFallDemoInput | undefined { return this.fallDemo.getInput(); }
  isFallDemoReadyForCapture(): boolean { return !this.disposed && this.fallDemo.isReadyForCapture(); }

  /** Replay only a read-only snapshot of a resource still visible in this project. A new
   * telemetry pose or resource change still invalidates and stops the replay immediately. */
  async replayFallDemo(input: RailSafetyFallDemoInput): Promise<boolean> {
    if (this.disposed || !this.context.canView || !this.context.active) return false;
    const current = this.fallDemoInput(input.resourceId);
    if (!current) throw new Error('工程引用的机械或支承配置当前不可用');
    const state = readMachineryState(input.state);
    if (!state) throw new Error('工程机械快照无效');
    this.fallDemoInputKey = JSON.stringify(current);
    return this.fallDemo.start({ resourceId: input.resourceId, resourceName: input.resourceName, state, support: input.support });
  }

  frameFallDemo(view: 'current' | 'side' | 'oblique' | 'top'): void {
    if (view === 'current' || this.disposed) return;
    const input = this.fallDemo.getInput(); if (!input) return;
    const p = input.state.placement, parameters = input.state.parameters;
    // Frame the entire possible 0–90° sweep, including the fallen boom, rather than
    // just the upright body. This changes only the viewer camera.
    const size = Math.max(parameters.boom_length_m ?? 0, parameters.total_height_m ?? 0, parameters.overall_height_m ?? 0, parameters.outrigger_lateral_m ?? 0, 5);
    const target = Cartesian3.fromDegrees(p.longitude, p.latitude, p.height + size * 0.18);
    const heading = CesiumMath.toRadians(this.fallDemo.getSnapshot().direction + (view === 'side' ? 90 : 145));
    const pitch = view === 'top' ? -Math.PI / 2 + 0.001 : view === 'side' ? -0.18 : -0.62;
    this.viewer.camera.cancelFlight();
    this.viewer.camera.lookAt(target, new HeadingPitchRange(heading, pitch, size * (view === 'top' ? 3 : 3.5)));
    this.viewer.camera.lookAtTransform(Matrix4.IDENTITY); this.requestRender();
  }

  /** Results come from the saved-boundary positioning evaluator, never from a drawing draft. */
  setGuardPositionStates(states: RailSafetyGuardPositionState[]): void {
    if (this.disposed || !this.context.active || !this.context.canView) return;
    this.guardPositions = clone(states.filter(({ guardId, result }) => {
      const guard = this.context.records.find(r => r.id === guardId && r.status !== 'deleted' && r.definition.kind === 'guard');
      return !!guard && (!result.sample || (result.sample.projectId === this.context.projectId
        && guard.definition.kind === 'guard' && result.sample.deviceId === guard.definition.workArea?.deviceId));
    }));
    // The per-second expiry evaluator may update prose without changing anything visible.
    const visualKey = JSON.stringify(this.guardPositions.map(({ guardId, result }) =>
      [guardId, result.state, result.isAlarm, result.source, result.sample]));
    if (visualKey === this.guardPositionsVisualKey) return;
    this.guardPositionsVisualKey = visualKey; this.render();
  }

  getResults(): RailSafetyMachineResult[] { return clone(this.results); }

  getMachineState(resourceId: string): MachineryState | undefined {
    if (this.disposed || !this.context.active || !this.context.canView) return;
    const state = this.stateFor(resourceId); return state ? clone(state) : undefined;
  }

  getSnapshot() {
    return { projectId: this.context.projectId, active: this.context.active, canView: this.context.canView,
      picking: !!this.picking, generation: this.generation, signature: this.signature, pending: this.pending,
      results: this.getResults(), entityIds: this.source.entities.values.map(e => e.id), layers: { ...this.layers },
      display: clone(this.display), displayObjects: this.getDisplayObjects(), labelsVisible: this.labelsVisible,
      fallDemo: this.fallDemo.getSnapshot(), guardPositions: clone(this.guardPositions) };
  }

  beginPickPoint(callback: (point: RailSafetyPick) => void): void {
    this.startPicking({ kind: 'point', points: [], pointCallback: callback });
  }

  beginPolygon(callback: (points: RailSafetyPick[]) => void): void {
    this.startPicking({ kind: 'polygon', points: [], polygonCallback: callback });
  }

  undoPoint(): void {
    if (this.picking?.kind !== 'polygon') return;
    this.picking.points.pop(); this.progress(); this.renderPicking();
  }

  finishPolygon(): void {
    if (this.picking?.kind !== 'polygon') return;
    const points = clone(this.picking.points);
    try { validateRailSafetyPolygon(points.map(({ longitude, latitude, height }) => ({ longitude, latitude, height }))); }
    catch (error) { this.progress(errorText(error)); return; }
    const callback = this.picking.polygonCallback;
    this.cancelPicking(); callback?.(points);
  }

  cancelPicking(): void {
    const wasPicking = !!this.picking;
    this.picking = undefined;
    this.pickAbort?.abort(); this.pickAbort = undefined;
    if (this.pickHandler && !this.pickHandler.isDestroyed()) this.pickHandler.destroy();
    this.pickHandler = undefined;
    if (this.previousCursor !== undefined && this.viewer.canvas.style.cursor === 'crosshair') this.viewer.canvas.style.cursor = this.previousCursor;
    this.previousCursor = undefined;
    this.renderPicking();
    if (wasPicking) this.options.onPickingChange?.(false);
  }

  async flyTo(id: string): Promise<boolean> {
    if (this.disposed || !this.context.active || !this.context.canView) return false;
    const entry = this.entries.find(e => e.id === id);
    const targetId = entry?.definition.kind === 'machine' ? entry.definition.resourceId : id;
    const entities = this.source.entities.values.filter(e => this.entitySelection.get(e.id)?.id === targetId && e.show);
    if (entities.length) {
      try { return await this.viewer.flyTo(entities, { duration: 0.7, offset: new HeadingPitchRange(0, -0.8, 0) }); }
      catch { return false; }
    }
    const state = this.stateFor(targetId);
    if (!state) return false;
    this.viewer.camera.flyTo({ destination: Cartesian3.fromDegrees(state.placement.longitude, state.placement.latitude,
      state.placement.height + Math.max(60, state.parameters.boom_length_m ?? 0) * 2), duration: 0.7 });
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.generation++; this.pending = 0; this.pendingResourceIds.clear(); this.cancelPicking(); this.abort.abort();
    this.stopObservingMachinery?.(); this.alarmResults.clear(); this.pendingAlarmVisibility.clear();
    if (this.computeTimer !== undefined) clearTimeout(this.computeTimer);
    this.computation.dispose();
    this.effectRenderLoop.dispose(); this.fallDemo.dispose(); this.guardPositions = [];
    this.assets.clear(); this.envelopes.clear(); this.envelopeTasks.clear(); this.liveStates.clear(); this.results = []; this.visuals = []; this.entries = [];
    this.entitySelection.clear();
    if (!this.selectionHandler.isDestroyed()) this.selectionHandler.destroy();
    if (!this.viewer.isDestroyed()) this.viewer.dataSources.remove(this.source, true);
  }

  private reconcile(delay = 0, changedResources?: ReadonlySet<string>): void {
    if (this.disposed) return;
    const input = JSON.stringify([this.context.projectId, this.context.sessionKey, this.context.actorId,
      this.context.active, this.context.canView, this.context.records, this.context.resources, this.draft, this.preview,
      [...this.liveStates].sort(([a], [b]) => a.localeCompare(b)),
      this.selected?.kind === 'machine' ? this.selected.id : undefined]);
    if (input === this.inputSignature) return;
    if (this.computeTimer !== undefined) { clearTimeout(this.computeTimer); this.computeTimer = undefined; }
    this.inputSignature = input; this.signature = signatureOf(input);
    const generation = ++this.generation;
    if (!this.context.active || !this.context.canView) {
      this.entries = []; this.results = []; this.visuals = []; this.pending = 0; this.pendingResourceIds.clear(); this.render(); this.publish(); return;
    }
    this.entries = this.context.records.filter(r => r.id !== this.draft?.id).map(r => ({
      id: r.id, name: r.name, taskId: r.taskId, definition: r.definition, revision: r.revision, deleted: r.status === 'deleted',
    }));
    if (this.draft) this.entries.push(this.draft);
    this.entries = this.entries.map(entry => {
      if (entry.deleted) return entry;
      try { return { ...entry, definition: validateRailSafetyDefinition(entry.definition) }; }
      catch (error) { return { ...entry, definitionError: errorText(error) }; }
    });
    // Unconfigured machines do not clutter the original workbench with new overlays.
    // A user explicitly selects a machine to preview its first safety configuration.
    const resources = this.context.resources.filter(r => r.status !== 'deleted' &&
      ((this.selected?.kind === 'machine' && this.selected.id === r.id)
        || this.entries.some(e => !e.deleted && e.definition.kind === 'machine' && e.definition.resourceId === r.id)));
    // A sensor update changes only its own geometry and comparisons. Preserve
    // other machines' results/visuals; unfinished work joins the new generation
    // and reuses its already queued envelope task instead of duplicating it.
    const dirty = changedResources ? new Set([...changedResources, ...this.pendingResourceIds]) : undefined;
    const evaluateResources = resources.filter(resource => !dirty || dirty.has(resource.id)
      || !this.results.some(result => result.resourceId === resource.id));
    const evaluatingIds = new Set(evaluateResources.map(resource => resource.id));
    this.visuals = dirty ? this.visuals.filter(visual => !evaluatingIds.has(visual.resourceId)
      && resources.some(resource => resource.id === visual.resourceId)) : [];
    this.results = resources.map(resource => evaluatingIds.has(resource.id) ? this.baseResult(resource)
      : { ...this.results.find(result => result.resourceId === resource.id)!, draft: this.isDraft(resource.id), signature: this.signature });
    this.pendingResourceIds.clear();
    for (const id of evaluatingIds) this.pendingResourceIds.add(id);
    this.pending = evaluatingIds.size;
    this.render(); this.publish();
    const evaluate = () => {
      this.computeTimer = undefined;
      if (this.disposed || generation !== this.generation) return;
      for (const resource of evaluateResources) void this.evaluate(resource, generation);
    };
    if (delay) this.computeTimer = setTimeout(evaluate, delay);
    else evaluate();
  }

  private baseResult(resource: Resource): RailSafetyMachineResult {
    const configs = this.entries.filter(e => !e.deleted && e.definition.kind === 'machine' && e.definition.resourceId === resource.id);
    const config = configs[0];
    return { resourceId: resource.id, resourceName: resource.name, recordId: config?.id,
      status: 'unknown', label: '待计算', message: '正在根据当前机械工况计算平面范围', draft: this.isDraft(resource.id),
      classification: 'unknown', classificationComplete: false, classificationReasons: [], alarms: [], activityStatus: 'unconfigured',
      warnings: [], limits: [], guards: [], signature: this.signature };
  }

  private isDraft(resourceId: string): boolean {
    // Even a sample numerically equal to initialization is transient: reporting
    // through the persisted-resource protocol requires ending the live binding.
    if (this.liveStates.has(resourceId)) return true;
    if (this.preview?.id === resourceId) return true;
    if (!this.draft) return false;
    if (this.draft.definition.kind === 'machine') return this.draft.definition.resourceId === resourceId;
    if (this.draft.definition.kind === 'guard') return this.draft.definition.resourceIds.includes(resourceId)
      || this.context.records.some(e => e.id === this.draft?.id && e.definition.kind === 'guard' && e.definition.resourceIds.includes(resourceId));
    return this.entries.some(e => !e.deleted && e.definition.kind === 'machine' && e.definition.resourceId === resourceId
      && e.definition.selectedLimitIds.includes(this.draft!.id));
  }

  private stateFor(resourceId: string): MachineryState | undefined {
    return readMachineryState(this.preview?.id === resourceId ? this.preview.state : this.liveStates.get(resourceId) ?? this.context.resources.find(r => r.id === resourceId)?.machinery);
  }

  private fallDemoInput(resourceId: string) {
    const resource = this.context.resources.find(r => r.id === resourceId && r.status !== 'deleted');
    const state = resource && this.stateFor(resourceId);
    if (!resource || !state || !this.context.active || !this.context.canView) return;
    const configs: Array<{ definition: RailSafetyDefinition }> = this.context.records.filter(r => r.id !== this.draft?.id
      && r.status !== 'deleted' && r.definition.kind === 'machine' && r.definition.resourceId === resourceId);
    if (this.draft?.definition.kind === 'machine' && this.draft.definition.resourceId === resourceId) configs.push(this.draft);
    if (configs.length > 1) return;
    let support: RailSafetyMachine['support'];
    if (configs[0]) {
      try {
        const definition = validateRailSafetyDefinition(configs[0].definition);
        if (definition.kind !== 'machine') return;
        support = definition.support;
      } catch { return; }
    }
    return { resourceId, resourceName: resource.name, state, support };
  }

  private invalidateFallDemo(): void {
    const id = this.fallDemo.getSnapshot().resourceId;
    if (id && JSON.stringify(this.fallDemoInput(id)) !== this.fallDemoInputKey) this.stopFallDemo();
  }

  private async evaluate(resource: Resource, generation: number): Promise<void> {
    const result = this.baseResult(resource);
    const live = () => !this.disposed && generation === this.generation && this.context.canView && this.context.active;
    let visual: MachineVisual | undefined;
    let state: MachineryState | undefined, definition: RailSafetyMachine | undefined, workRange: RailSafetyWorkRange | undefined;
    let incompleteMachineDraft: string | undefined;
    const savedLimitAssessments: RailSafetyMachineResult['limits'] = [];
    try {
      state = this.stateFor(resource.id);
      if (!state) throw new Error('机械模型、尺寸或站位不完整，无法判断');
      const configs = this.entries.filter(e => !e.deleted && e.definition.kind === 'machine' && e.definition.resourceId === resource.id);
      if (configs.length > 1) throw new Error('存在重复机械管控配置，请先核对配置');
      const entry = configs[0];
      let comparisonTaskId = entry?.taskId;
      definition = entry?.definition as RailSafetyMachine | undefined;
      if (entry?.definitionError) {
        incompleteMachineDraft = `机械管控草稿未完成：${entry.definitionError}`;
        const saved = this.context.records.find(record => record.id === entry.id && record.status !== 'deleted'
          && record.definition.kind === 'machine' && record.definition.resourceId === resource.id);
        definition = undefined;
        if (saved) {
          try { const validated = validateRailSafetyDefinition(saved.definition); if (validated.kind === 'machine') { definition = validated; comparisonTaskId = saved.taskId; } }
          catch { /* An invalid persisted record cannot provide a monitoring boundary. */ }
        }
        if (!definition) throw new Error(incompleteMachineDraft);
      }
      const asset = await this.loadAsset(state.assetId);
      if (!live()) return;
      if (asset.version !== state.assetVersion || asset.id !== state.assetId) throw new Error('机械模型版本不匹配，无法判断');
      workRange = computeMachineryWorkRange(asset, state);
      if (definition?.workRange) workRange = { ...workRange, source: 'user-defined', radiusMeters: undefined,
        polygon: transformAttachedRange(definition.workRange, state.placement).map(p => projectWgs84ToLocal(p, state!.placement)) };
      result.workRangeSource = workRange.source; result.workRadiusMeters = workRange.radiusMeters;
      const key = JSON.stringify([state.assetId, state.assetVersion, state.parameters, state.proportional, state.placement, definition?.support]);
      const cached = this.envelopes.get(resource.id);
      let envelope: Envelope;
      if (definition?.fallRange) {
        const polygon = transformAttachedRange(definition.fallRange, state.placement).map(p => projectWgs84ToLocal(p, state!.placement));
        const maximum = Math.max(...polygon.map(p => Math.hypot(p.x, p.y)));
        envelope = { status: 'estimated', origin: state.placement, polygon, landingPoints: polygon, supportPolygon: [],
          maxDistanceMeters: maximum, envelopeRadiusMeters: maximum, samplingMarginMeters: 0, stripMarginMeters: 0,
          supportSource: 'user-defined', method: 'user-defined-attached-range', assumptions: [], warnings: ['倾覆范围采用用户绘制范围，随机械站位与朝向移动'] };
      } else if (cached?.key === key) envelope = cached.value;
      else {
        // Queue cancellation is per resource. Never share a cancellable request
        // between two distinct machines which happen to have identical poses.
        const taskKey = JSON.stringify([resource.id, key]);
        let task = this.envelopeTasks.get(taskKey);
        if (!task) {
          task = this.computation.compute(asset, state, definition?.support, resource.id); this.envelopeTasks.set(taskKey, task);
          const complete = () => { if (this.envelopeTasks.get(taskKey) === task) this.envelopeTasks.delete(taskKey); };
          void task.then(complete, complete);
        }
        try { envelope = await task; }
        catch (error) { envelope = { status: 'unavailable', origin: state.placement, polygon: [], landingPoints: [], supportPolygon: [],
          maxDistanceMeters: 0, envelopeRadiusMeters: 0, samplingMarginMeters: 0, stripMarginMeters: 0,
          supportSource: 'unavailable', method: 'unavailable', assumptions: [], warnings: [errorText(error)] }; }
      }
      if (!live()) return;
      if (!definition?.fallRange) this.envelopes.set(resource.id, { key, value: envelope });
      result.maxDistanceMeters = envelope.maxDistanceMeters;
      result.supportSource = envelope.supportSource;
      result.warnings = [...envelope.warnings, '仅进行平面几何筛查；不代表三维碰撞判定或施工安全批准'];
      visual = { resourceId: resource.id, envelope, workRange, fallRangeSource: definition?.fallRange ? '用户自定义倾覆范围' : undefined, intersections: [], touchingLimitIds: [] };
      for (const guard of this.entries.filter(e => !e.deleted && e.definition.kind === 'guard' && e.definition.resourceIds.includes(resource.id))) {
        if (guard.definition.kind !== 'guard') continue;
        if (guard.definitionError) result.guards.push({ id: guard.id, name: guard.name, containsStation: false, known: false, message: guard.definitionError });
        else {
          try {
            const polygon = guard.definition.polygon.map(p => projectWgs84ToLocal(p, envelope.origin));
            result.guards.push({ id: guard.id, name: guard.name, known: true,
              containsStation: pointInPolygon({ x: 0, y: 0 }, polygon) !== 'outside',
              message: '仅判断机械站位；不代表全部作业范围已有防护',
            });
          } catch (error) {
            result.guards.push({ id: guard.id, name: guard.name, containsStation: false, known: false, message: errorText(error) });
          }
        }
      }
      if (!definition?.selectedLimitIds.length) throw new Error('尚未选用铁路安全限界，无法判断侵限');
      for (const limitId of definition.selectedLimitIds) {
        const limit = this.entries.find(e => e.id === limitId);
        if (!limit || limit.deleted || limit.definition.kind !== 'limit' || limit.definitionError) {
          result.limits.push({ id: limitId, name: limit?.name ?? '不可用限界', status: 'unknown',
            message: limit?.definitionError ?? '限界已删除、无权查看或不存在，请重新核对选用范围' });
          // An unfinished editor ring must not clear an existing alarm against the saved boundary.
          // Public draft status stays unknown; saved hazards are retained as a separate evidence channel.
          if (limit?.definitionError && !limit.deleted) {
            const saved = this.context.records.find(record => record.id === limitId && record.status !== 'deleted' && record.definition.kind === 'limit');
            if (saved && (!saved.taskId || saved.taskId === comparisonTaskId)) try {
              const validated = validateRailSafetyDefinition(saved.definition);
              if (validated.kind === 'limit') {
                const polygon = validated.polygon.map(p => projectWgs84ToLocal(p, envelope.origin));
                const falling = envelope.status === 'estimated' ? intersectPolygons(envelope.polygon, polygon) : undefined;
                const working = intersectPolygons(workRange.polygon, polygon);
                savedLimitAssessments.push({ id: limitId, name: `${saved.name}（已保存限界，草稿未完成）`, limitType: validated.limitType ?? 'equipment',
                  status: !falling ? 'unknown' : falling.relation === 'disjoint' ? 'clear' : falling.relation,
                  workStatus: working.relation === 'disjoint' ? 'clear' : working.relation });
                result.warnings.push(`限界「${saved.name}」草稿未完成，报警继续使用已保存边界`);
              }
            } catch { /* No valid saved comparison; retain unknown rather than guessing a clearance. */ }
          }
          continue;
        }
        // Match the server's reference rule: global limits or the configuration's own task only.
        if (limit.taskId && limit.taskId !== comparisonTaskId) {
          result.limits.push({ id: limit.id, name: limit.name, status: 'unknown', message: '所选限界属于不同任务，请重新核对选用范围' });
          continue;
        }
        try {
          const polygon = limit.definition.polygon.map(p => projectWgs84ToLocal(p, envelope.origin));
          const intersection = envelope.status === 'estimated' ? intersectPolygons(envelope.polygon, polygon) : undefined;
          const working = intersectPolygons(workRange.polygon, polygon);
          const status = !intersection ? 'unknown' : intersection.relation === 'disjoint' ? 'clear' : intersection.relation;
          const workStatus = working.relation === 'disjoint' ? 'clear' : working.relation;
          result.limits.push({ id: limit.id, name: limit.name, limitType: limit.definition.limitType ?? 'equipment', status, workStatus,
            distanceMeters: intersection?.distanceMeters, message: !intersection ? envelope.warnings.join('；') : undefined });
          if (status === 'touching') visual.touchingLimitIds.push(limit.id);
          if (intersection?.intersectionPolygons.length) visual.intersections.push({ limitId: limit.id, polygons: intersection.intersectionPolygons });
        } catch (error) {
          result.limits.push({ id: limit.id, name: limit.name, status: 'unknown', message: errorText(error) });
        }
      }
      const distances = result.limits.flatMap(l => l.distanceMeters === undefined ? [] : [l.distanceMeters]);
      if (distances.length) result.nearestDistanceMeters = Math.min(...distances);
      // An incomplete limit set must never be reported as clear. Known overlaps remain visible.
      const incomplete = result.limits.some(l => l.status === 'unknown');
      result.status = result.limits.some(l => l.status === 'overlap') ? 'overlap'
        : result.limits.some(l => l.status === 'touching') ? 'touching' : incomplete ? 'unknown' : 'clear';
      result.label = { overlap: '平面潜在侵限', touching: '接触限界边界', clear: '本次平面筛查未发现相交', unknown: '限界不完整，待核实' }[result.status];
      result.message = incomplete ? '部分所选限界不可用，当前筛查不完整；已有相交结果仍保留'
        : result.status === 'overlap' ? '倾覆几何外包与用户定义限界存在平面重叠'
        : result.status === 'touching' ? '倾覆几何外包接触用户定义限界边界'
        : '按当前参数与已选限界未发现平面相交；未判断高程方向及实际稳定性';
    } catch (error) {
      result.status = 'unknown'; result.label = '待核实／无法判定'; result.message = errorText(error);
    } finally {
      if (live()) {
        if (state) Object.assign(result, assessMachineryConstruction({ state, definition, limits: [...result.limits, ...savedLimitAssessments], workRange }));
        if (incompleteMachineDraft) {
          const notice = incompleteMachineDraft + (definition ? '；报警继续使用已保存机械管控配置' : '；尚无有效的已保存配置');
          result.classificationComplete = false; result.classificationReasons.push(notice); result.warnings.push(notice);
          if (result.classification === 'C') { result.classification = 'unknown'; result.classifications = []; }
          if (result.status === 'clear') { result.status = 'unknown'; result.label = '草稿未完成，待核实'; }
          result.message = notice;
        }
        const index = this.results.findIndex(r => r.resourceId === resource.id);
        if (index >= 0) this.results[index] = result;
        if (visual) this.visuals.push(visual);
        this.pendingResourceIds.delete(resource.id);
        this.pending = this.pendingResourceIds.size; this.render(); this.publish();
      }
    }
  }

  private loadAsset(id: MachineryState['assetId']): Promise<LoadedMachineryAsset> {
    let promise = this.assets.get(id);
    if (!promise) {
      promise = loadMachineryAsset(id, { signal: this.abort.signal }); this.assets.set(id, promise);
      void promise.catch(() => { if (this.assets.get(id) === promise) this.assets.delete(id); });
    }
    return promise;
  }

  private publish(): void { this.options.onResults?.(this.getResults()); }

  private add(entity: Entity.ConstructorOptions, kind: 'machine' | 'guard' | 'limit', id: string): void {
    const suffix = String(entity.id).slice(`${PREFIX}${kind}:${id}:`.length);
    const alarm = kind === 'machine' && (suffix === 'alarm' || suffix.startsWith('alarm-ripple-'));
    const displayKind: RailSafetyDisplayObjectKind = kind === 'machine' ? suffix.startsWith('work-range') ? 'machineWorkRange'
      : suffix.startsWith('activity-range') ? 'machineActivity' : suffix.startsWith('construction-zone:') ? 'constructionZone' : 'envelope' : kind === 'limit' ? 'limit'
      : suffix.startsWith('work-area') ? 'workArea' : suffix === 'area' ? 'responsibility' : 'personnel';
    const displayId = displayKind === 'constructionZone' ? `${id}:${suffix.slice('construction-zone:'.length).replace(/:label$/, '')}` : id;
    if (!alarm && this.objectVisibility[`rail:${displayKind}:${displayId}`] === false) return;
    if (!alarm && !this.labelsVisible && entity.label) entity = { ...entity, label: undefined };
    const replacement = new Entity(entity);
    let added = this.source.entities.getById(replacement.id);
    if (added) {
      // Removing and re-adding the same ID inside suspendEvents hides the replacement
      // from Cesium visualizers. Keep Entity identity and raise its property changes instead.
      added.name = replacement.name;
      // Assign undefined too, so switching representation clears obsolete graphics.
      added.position = replacement.position; added.orientation = replacement.orientation;
      added.polygon = replacement.polygon; added.polyline = replacement.polyline; added.wall = replacement.wall;
      added.point = replacement.point; added.label = replacement.label; added.model = replacement.model;
      added.billboard = replacement.billboard;
    } else added = this.source.entities.add(replacement);
    this.renderedEntityIds.add(added.id);
    this.entitySelection.set(added.id, { kind, id });
  }

  private rangeCategory(id: string): keyof RailSafetyRangeColors {
    if (id.includes(':work-area') || id.includes(':work-range')) return 'workArea';
    if (id.includes(':activity-range') || id.includes(':construction-zone:')) return 'responsibility';
    if (id.startsWith(`${PREFIX}guard:`)) return 'responsibility';
    if (id.startsWith(`${PREFIX}limit:`)) return 'limit';
    if (id.endsWith(':support')) return 'support';
    if (id.includes(':intersection:') || id.includes(':contact:')) return 'risk';
    return 'envelope';
  }

  private rangeMaterial(color: Color, category: keyof RailSafetyRangeColors) {
    return createRailSafetyEffectMaterial({ color, effect: this.display.effects[category] });
  }

  private syncEffectAnimation(): void {
    const active = this.context.active && this.context.canView && this.source.show && this.source.entities.values.some(entity =>
      entity.show && ((!this.reducedMotion?.matches && entity.id.endsWith(':alarm')) || [entity.polygon?.material, entity.polyline?.material, entity.wall?.material].some(material => material && isRailSafetyEffectMaterialAnimated(material))));
    this.effectRenderLoop.setActive(active);
  }

  private polygon(id: string, name: string, positions: RailSafetyPosition[], color: Color, kind: 'machine' | 'guard' | 'limit', owner: string,
    fill = 0.13, display?: RailSafetyAreaDisplay, emphasis = false): void {
    if (positions.length < 3 || !positions.every(positionValid)) return;
    const selected = this.selected?.kind === kind && this.selected.id === owner;
    const category = this.rangeCategory(id);
    const draped = !!display && display.surface !== 'absolute';
    const displayPositions = draped ? simplifyRailSafetyDisplayRing(positions) : positions;
    const points = displayPositions.map(p => world(p, draped ? 0 : 0.06));
    const alpha = !display && selected ? Math.min(0.5, fill + 0.10) : fill;
    this.add({ id, name, polygon: { hierarchy: new PolygonHierarchy(points), perPositionHeight: !draped,
      // Omitting height/extrusion allows Cesium GroundPrimitive to classify the loaded surface.
      classificationType: display?.surface === 'terrain' ? ClassificationType.TERRAIN : ClassificationType.BOTH,
      fill: emphasis || display?.style !== 'outline', material: this.rangeMaterial(color.withAlpha(alpha), category), outline: false,
      zIndex: emphasis ? 10 : kind === 'guard' ? 2 : 3 },
      polyline: this.areaLine([...points, points[0]], color, display, selected, emphasis, category),
    }, kind, owner);
  }

  private areaLine(positions: Cartesian3[], color: Color, display?: RailSafetyAreaDisplay, selected = false, emphasis = false, category: keyof RailSafetyRangeColors = 'envelope') {
    const width = display ? Math.max(display.lineWidth, emphasis ? 4 : 0) + (selected ? 1.5 : 0) : selected ? 3 : 1.6;
    const draped = !!display && display.surface !== 'absolute';
    const effect = this.display.effects[category];
    const material = this.rangeMaterial(color, category);
    return { positions, width,
      // Solid category colors avoid the ground outline shader's sub-pixel striping on software WebGL.
      material: (effect.mode === 'static' || effect.intensity === 0) && display && !draped ? new PolylineOutlineMaterialProperty({ color, outlineColor: Color.BLACK.withAlpha(0.85), outlineWidth: Math.min(1, width * 0.4) }) : material,
      clampToGround: draped,
      classificationType: display?.surface === 'terrain' ? ClassificationType.TERRAIN : ClassificationType.BOTH,
      zIndex: emphasis ? 20 : 12 };
  }

  /** A display curtain follows each recorded vertex height; it is not a 3D clearance calculation. */
  private limitWall(entry: Entry): void {
    if (entry.definition.kind !== 'limit') return;
    const polygon = entry.definition.polygon;
    if (polygon.length < 3 || !polygon.every(positionValid)) return;
    const { wallHeight, wallOpacity } = this.display.limits;
    const color = Color.fromCssColorString(this.display.colors.limit);
    const closed = [...polygon, polygon[0]], selected = this.selected?.kind === 'limit' && this.selected.id === entry.id;
    this.add({ id: `${PREFIX}limit:${entry.id}:wall`, name: `${entry.name} · 立面显示墙（${wallHeight}m）`,
      wall: { positions: closed.map(p => world(p)), minimumHeights: closed.map(p => p.height),
        maximumHeights: closed.map(p => p.height + wallHeight), material: this.rangeMaterial(color.withAlpha(wallOpacity), 'limit'), outline: false },
      // Keep a readable top edge even when the wall face is transparent.
      polyline: { positions: closed.map(p => world(p, wallHeight)), width: selected ? 3 : 2,
        material: this.rangeMaterial(color, 'limit'), clampToGround: false },
    }, 'limit', entry.id);
  }

  private label(id: string, name: string, position: RailSafetyPosition, color: Color, kind: 'machine' | 'guard' | 'limit', owner: string,
    options: { point?: boolean | 'farthest'; lift?: number; alwaysReadable?: boolean; pixelOffset?: number; surface?: RailSafetyAreaDisplay['surface']; textColor?: Color } = {}): void {
    if (!positionValid(position)) return;
    const fontReady = this.ensureLabelFont(name);
    const heightReference = options.surface === 'model' ? HeightReference.CLAMP_TO_GROUND
      : options.surface === 'terrain' ? HeightReference.CLAMP_TO_TERRAIN : HeightReference.NONE;
    // Cesium's clamped PointVisualizer can reuse an alarm billboard without resetting its size or offset.
    const clampedProjection = options.point === 'farthest' && heightReference !== HeightReference.NONE;
    this.add({ id, name, position: world(position, options.lift ?? 0.16),
      point: options.point === false ? undefined : { show: options.point === 'farthest' ? !clampedProjection : undefined,
        pixelSize: 9, color, outlineColor: Color.BLACK, outlineWidth: 1, disableDepthTestDistance: 0, heightReference },
      billboard: clampedProjection ? { image: farthestPointImage, color, width: 11, height: 11, scale: 1,
        horizontalOrigin: HorizontalOrigin.CENTER, verticalOrigin: VerticalOrigin.CENTER, pixelOffset: Cartesian2.ZERO,
        disableDepthTestDistance: 0, heightReference } : undefined,
      // Render immediately with the system font; refreshing with a different font key avoids Cesium's cached fallback glyphs.
      label: { text: name, font: fontReady ? '13px "Noto Sans SC", "Microsoft YaHei", sans-serif' : '13px "Microsoft YaHei", sans-serif',
        fillColor: options.textColor ?? Color.WHITE, outlineColor: Color.BLACK,
        outlineWidth: 3, style: LabelStyle.FILL_AND_OUTLINE, verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, options.pixelOffset ?? -12), showBackground: true, backgroundColor: Color.BLACK.withAlpha(0.65), heightReference,
        disableDepthTestDistance: options.alwaysReadable ? Number.POSITIVE_INFINITY : 0,
      },
    }, kind, owner);
  }

  private guardStation(id: string, name: string, station: RailSafetyPosition): void {
    if (!positionValid(station)) return;
    const entityId = `${PREFIX}guard:${id}:station`;
    const personnel = this.display.personnel;
    if (personnel.representation === 'point') {
      this.label(entityId, name, station, BLUE, 'guard', id, { alwaysReadable: true });
      return;
    }
    const position = world(station, 0.03);
    this.add({ id: entityId, name, position,
      // Cesium converts the asset's +Z forward / +Y up to +X forward / +Z up.
      // A -90 degree offset expresses the UI heading as clockwise from north.
      orientation: Transforms.headingPitchRollQuaternion(position, new HeadingPitchRoll(CesiumMath.toRadians(personnel.heading - 90), 0, 0)),
      model: { uri: '/models/rail-safety/guard.gltf', scale: personnel.scale, minimumPixelSize: 40,
        maximumScale: 8 * personnel.scale, heightReference: HeightReference.NONE,
        silhouetteColor: BLUE, silhouetteSize: this.selected?.kind === 'guard' && this.selected.id === id ? 2 : 0 },
    }, 'guard', id);
    // Keep the recorded foot height. Clamping personnel to tiles can relocate a person beneath a bridge onto its deck.
    this.label(`${entityId}:label`, name, station, BLUE, 'guard', id,
      { point: false, lift: 1.8 * personnel.scale + 0.3, pixelOffset: -40, alwaysReadable: true });
  }

  private guardWorkArea(entry: Entry, savedMonitoringOnly = false): void {
    if (entry.definition.kind !== 'guard') return;
    const saved = this.context.records.find(r => r.id === entry.id && r.status !== 'deleted');
    const savedArea = saved?.definition.kind === 'guard' ? saved.definition.workArea : undefined;
    const state = this.guardPositions.find(value => value.guardId === entry.id)?.result;
    const result = state?.sample && (state.sample.projectId !== this.context.projectId || state.sample.deviceId !== savedArea?.deviceId) ? undefined : state;
    const draftArea = savedMonitoringOnly || (this.draft?.id === entry.id && JSON.stringify(entry.definition.workArea) !== JSON.stringify(savedArea));
    const stateText = `${result?.sample?.source === 'simulated' ? '模拟 · ' : ''}${result ? { inside: '区域内', outside: '越界', uncertain: '边界附近待核实', stale: '定位过期',
      unconfigured: '未配置监测', 'no-fix': '等待定位' }[result.state] : '等待定位'}`;
    const measuredColor = result?.state === 'inside' ? GREEN : result?.state === 'outside' ? RED
      : result?.state === 'uncertain' ? ORANGE : Color.LIGHTGRAY;
    // The area's chosen colour identifies its purpose; tracking status stays in the label and position marker.
    const workAreaColor = Color.fromCssColorString(this.display.colors.workArea);
    const drawArea = (suffix: string, polygon: RailSafetyPosition[], title: string, color: Color, alarm = false, textColor = color) => {
      this.polygon(`${PREFIX}guard:${entry.id}:work-area${suffix}`, title, polygon, color, 'guard', entry.id,
        alarm ? Math.max(0.28, this.display.guards.opacity) : Math.min(0.25, this.display.guards.opacity), this.display.guards, alarm);
      this.label(`${PREFIX}guard:${entry.id}:work-area${suffix}:label`, title, polygon[0], color, 'guard', entry.id,
        { point: false, surface: this.display.guards.surface, alwaysReadable: true, textColor });
    };
    if (draftArea && savedArea) drawArea(':saved', savedArea.polygon, `${entry.name}已保存工作区 · ${stateText}`,
      workAreaColor, result?.state === 'outside', measuredColor);
    if (entry.definition.workArea && !savedMonitoringOnly) drawArea('', entry.definition.workArea.polygon,
      draftArea ? `${entry.name}工作区域草稿（不用于定位判断）` : `${entry.name}工作区域 · ${stateText}`,
      draftArea ? PURPLE : workAreaColor, !draftArea && result?.state === 'outside', draftArea ? PURPLE : measuredColor);
    const sample = result?.sample;
    if (!sample || !positionValid(sample.position)) return;
    const source = sample.source === 'simulated' ? '模拟定位' : '定位';
    const color = result.state === 'outside' ? RED : ['stale', 'no-fix', 'unconfigured'].includes(result.state) ? Color.LIGHTGRAY
      : result.state === 'uncertain' || sample.source === 'simulated' ? ORANGE : GREEN;
    // The tracked coordinate remains separate from the explicitly chosen fixed station.
    this.label(`${PREFIX}guard:${entry.id}:position`, `${entry.name} · ${source} · ${stateText}（精度±${sample.accuracyMeters.toFixed(1)}m）`,
      sample.position, color, 'guard', entry.id, { alwaysReadable: true });
  }

  /** Cesium caches glyph bitmaps: reload labels after the local CJK face becomes available. */
  private ensureLabelFont(text: string): boolean {
    if (typeof document === 'undefined' || !document.fonts || this.fontTexts.has(text)) return true;
    if (this.fontTasks.has(text)) return false;
    this.fontTasks.add(text);
    this.fontStylesheet ??= new Promise<void>(resolve => {
      let link = document.querySelector<HTMLLinkElement>('link[data-management-fonts]');
      if (link?.sheet) { resolve(); return; }
      if (!link) {
        link = document.createElement('link'); link.rel = 'stylesheet'; link.href = '/management/fonts/fonts.css';
        link.dataset.managementFonts = '';
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => resolve(), { once: true });
        document.head.append(link);
      } else {
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => resolve(), { once: true });
      }
    });
    void this.fontStylesheet.then(() => document.fonts.load('13px "Noto Sans SC"', text)).then(() => {
      this.fontTexts.add(text); this.fontTasks.delete(text);
      if (!this.disposed) this.render();
    }).catch(() => {
      this.fontTexts.add(text); this.fontTasks.delete(text);
      if (!this.disposed) this.render();
    });
    return false;
  }

  private render(): void {
    if (this.disposed) return;
    const demo = this.fallDemo.getSnapshot();
    const allowed = this.context.canView && this.context.active;
    this.fallDemo.setDisplay({
      footprintVisible: allowed && this.layers.envelopes && this.display.envelopes.representation !== 'overview'
        && (!demo.resourceId || this.objectVisibility[`rail:envelope:${demo.resourceId}`] !== false),
      modelVisible: allowed,
      area: this.display.envelopes,
      color: this.display.colors.envelope,
      effect: this.display.effects.envelope,
    });
    this.fallDemo.refreshLabelFont();
    this.source.entities.suspendEvents();
    try {
      this.renderedEntityIds.clear(); this.entitySelection.clear(); this.alarmResults.clear();
      if (!this.context.canView || !this.context.active) return;
      const colors = {
        responsibility: Color.fromCssColorString(this.display.colors.responsibility),
        limit: Color.fromCssColorString(this.display.colors.limit),
        envelope: Color.fromCssColorString(this.display.colors.envelope),
        risk: Color.fromCssColorString(this.display.colors.risk),
        support: Color.fromCssColorString(this.display.colors.support),
      };
      for (const entry of this.entries) {
        if (entry.deleted) continue;
        if (entry.definitionError) {
          // Editing an incomplete draft must not hide monitoring against the saved boundary.
          if (entry.definition.kind === 'guard' && this.layers.guards) {
            const saved = this.context.records.find(r => r.id === entry.id && r.status !== 'deleted' && r.definition.kind === 'guard');
            if (saved) this.guardWorkArea({ id: saved.id, name: saved.name, definition: saved.definition }, true);
          }
          continue;
        }
        const definition = entry.definition;
        if (definition.kind === 'guard' && this.layers.guards) {
          this.polygon(`${PREFIX}guard:${entry.id}:area`, `${entry.name}负责区域`, definition.polygon, colors.responsibility, 'guard', entry.id,
            this.display.guards.opacity, this.display.guards);
          this.guardStation(entry.id, entry.name, definition.station);
          this.guardWorkArea(entry);
        } else if (definition.kind === 'limit' && this.layers.limits) {
          if (this.display.limits.representation !== 'wall') this.polygon(`${PREFIX}limit:${entry.id}:area`, entry.name, definition.polygon, colors.limit, 'limit', entry.id, 0.16);
          if (this.display.limits.representation !== 'plane') this.limitWall(entry);
          this.label(`${PREFIX}limit:${entry.id}:name`, entry.name, definition.polygon[0], colors.limit, 'limit', entry.id,
            { lift: this.display.limits.representation === 'plane' ? 0.16 : this.display.limits.wallHeight + 0.16, textColor: colors.limit });
        }
      }
      if (this.layers.envelopes) for (const visual of this.visuals) {
        const { resourceId, envelope } = visual;
        if (envelope.status !== 'estimated') continue;
        const display = this.display.envelopes;
        const currentProjection = demo.active && demo.resourceId === resourceId && demo.projectionReady && !demo.projectionError;
        const overviewDisplay = currentProjection && display.representation === 'both' ? { ...display, style: 'outline' as const } : display;
        const convert = (points: Point2[]) => points.map(p => unprojectLocalToWgs84(p, envelope.origin));
        this.polygon(`${PREFIX}machine:${resourceId}:support`, '计算支承区域', convert(envelope.supportPolygon), colors.support, 'machine', resourceId,
          Math.min(0.12, display.opacity / 2), display);
        // A single direction/angle is not the all-direction assessment. Hide its old
        // overview highlights as a unit; the unchanged results retain that explicit scope.
        if (currentProjection && display.representation === 'pose') continue;
        this.polygon(`${PREFIX}machine:${resourceId}:envelope`, visual.fallRangeSource ?? '全方向倾覆保守外包', convert(envelope.polygon), colors.envelope, 'machine', resourceId,
          overviewDisplay.opacity, overviewDisplay);
        const farthest = envelope.landingPoints.reduce<Point2 | undefined>((best, p) => !best || Math.hypot(p.x, p.y) > Math.hypot(best.x, best.y) ? p : best, undefined);
        if (farthest) {
          const point = unprojectLocalToWgs84(farthest, envelope.origin);
          this.label(`${PREFIX}machine:${resourceId}:farthest`, `扫掠最远投影 ${envelope.maxDistanceMeters.toFixed(2)} m`, point, colors.envelope, 'machine', resourceId,
            { point: 'farthest', surface: display.surface, alwaysReadable: true });
          const origin = { ...envelope.origin, height: envelope.origin.height ?? 0 };
          this.add({ id: `${PREFIX}machine:${resourceId}:radius`, name: '站位至最远几何落点',
            polyline: this.areaLine([world(origin, 0.08), world(point, 0.08)], colors.envelope, display),
          }, 'machine', resourceId);
        }
        for (const hit of visual.intersections) hit.polygons.forEach((polygon, i) => this.polygon(
          `${PREFIX}machine:${resourceId}:intersection:${hit.limitId}:${i}`, '平面潜在侵限相交区', convert(polygon), colors.risk, 'machine', resourceId,
          Math.max(0.48, display.opacity), display, true));
        for (const limitId of visual.touchingLimitIds) {
          const limit = this.entries.find(entry => entry.id === limitId);
          if (limit?.definition.kind !== 'limit' || limit.definitionError) continue;
          const positions = limit.definition.polygon.map(p => world(p, 0.1));
          this.add({ id: `${PREFIX}machine:${resourceId}:contact:${limitId}`, name: '发生接触的限界边线',
            polyline: this.areaLine([...positions, positions[0]], colors.risk, display, false, true, 'risk'),
          }, 'machine', resourceId);
        }
      }
      for (const visual of this.visuals) {
        if (this.layers.workRanges && visual.workRange) this.polygon(`${PREFIX}machine:${visual.resourceId}:work-range`,
          visual.workRange.source === 'user-defined' ? '用户自定义机械工作范围' : visual.workRange.source === 'model-rotation' ? '吊臂全回转工作范围' : '机械当前姿态工作投影',
          visual.workRange.polygon.map(p => unprojectLocalToWgs84(p, visual.workRange!.origin)), Color.fromCssColorString(this.display.colors.workArea),
          'machine', visual.resourceId, Math.min(0.2, this.display.envelopes.opacity), this.display.envelopes);
      }
      for (const entry of this.entries) {
        if (entry.deleted || entry.definitionError || entry.definition.kind !== 'machine') continue;
        const definition = entry.definition, id = definition.resourceId;
        if (this.layers.activityAreas && definition.activityPolygon) this.polygon(`${PREFIX}machine:${id}:activity-range`, '机械允许活动范围',
          definition.activityPolygon, BLUE, 'machine', id, 0.08, this.display.envelopes);
        if (this.layers.constructionZones) for (const zone of definition.constructionZones ?? []) {
          const color = { window: RED, A: ORANGE, B: PURPLE, C: GREEN }[zone.classification];
          this.polygon(`${PREFIX}machine:${id}:construction-zone:${zone.id}`, zone.name, zone.polygon, color, 'machine', id, 0.10, this.display.envelopes);
          this.label(`${PREFIX}machine:${id}:construction-zone:${zone.id}:label`, zone.name, zone.polygon[0], color, 'machine', id,
            { point: false, surface: this.display.envelopes.surface, textColor: color });
        }
      }
      for (const result of this.results) {
        if (!result.alarms.length) continue;
        this.alarmResults.set(result.resourceId, result);
        if (this.isAlarmModelVisible(result.resourceId)) this.machineAlarm(result);
      }
    } finally {
      for (const entity of [...this.source.entities.values]) {
        if (!entity.id.startsWith(`${PREFIX}drawing:`) && !this.renderedEntityIds.has(entity.id)) this.source.entities.remove(entity);
      }
      this.source.entities.resumeEvents(); this.syncEffectAnimation(); this.renderPicking(); this.requestRender();
    }
  }

  private isAlarmModelVisible(id: string): boolean {
    if (!this.options.machineryEntities) return this.stateFor(id)?.visible === true;
    const model = this.options.machineryEntities.getById(`machinery:${id}`);
    return !!(model?.isShowing && model.model && model.position);
  }

  /** Model loads and visibility switches update only their existing assessment's graphics. */
  private syncMachineAlarmVisibility(): void {
    if (this.disposed) return;
    const hidden = new Set<string>();
    let updated = false;
    this.source.entities.suspendEvents();
    try {
      for (const id of this.pendingAlarmVisibility) {
        const result = this.alarmResults.get(id), key = `${PREFIX}machine:${id}:alarm`;
        const visible = this.isAlarmModelVisible(id);
        if (!result || visible === this.renderedEntityIds.has(key)) continue;
        if (visible) this.machineAlarm(result);
        else hidden.add(id);
        updated = true;
      }
      if (hidden.size) for (const [entityId, owner] of this.entitySelection) {
        if (owner.kind !== 'machine' || !hidden.has(owner.id)) continue;
        const key = `${PREFIX}machine:${owner.id}:alarm`;
        if (entityId !== key && !entityId.startsWith(key + '-')) continue;
        this.source.entities.removeById(entityId);
        this.renderedEntityIds.delete(entityId);
        this.entitySelection.delete(entityId);
      }
    } finally { this.pendingAlarmVisibility.clear(); this.source.entities.resumeEvents(); }
    if (updated) { this.syncEffectAnimation(); this.requestRender(); }
  }

  /** Alarm graphics remain independent of range and ordinary-label visibility. */
  private machineAlarm(result: RailSafetyMachineResult): void {
    const state = this.stateFor(result.resourceId); if (!state) return;
    const content = alarmContent(result);
    const id = `${PREFIX}machine:${result.resourceId}:alarm`;
    const position = world(state.placement, (state.parameters.body_height_m ?? 0) + 0.15);
    const projectionId = `${PREFIX}machine:${result.resourceId}:farthest`;
    const projection = this.renderedEntityIds.has(projectionId) && this.source.entities.getById(projectionId);
    const projectionLabel = projection && projection.label ? projection.position?.getValue() : undefined;
    this.add({ id, name: content.text, position,
      point: { pixelSize: 8, color: RED, outlineColor: Color.WHITE, outlineWidth: 1.5, disableDepthTestDistance: Infinity },
      billboard: this.alarmCards.billboard(this.viewer, position, content, this.ensureLabelFont(content.text), projectionLabel),
    }, 'machine', result.resourceId);
    for (const index of [0, 1]) {
      this.add({ id: id + '-ripple-' + index, name: content.text, position,
        billboard: alarmRipple(index, !!this.reducedMotion?.matches) }, 'machine', result.resourceId);
    }
  }

  private startPicking(picking: Picking): void {
    this.cancelPicking();
    if (this.disposed || !this.context.canView || !this.context.active) return;
    // A visual-only model must never become the picked support or personnel surface.
    this.stopFallDemo();
    this.picking = picking;
    const handler = new ScreenSpaceEventHandler(this.viewer.canvas), abort = new AbortController();
    this.pickHandler = handler; this.pickAbort = abort;
    this.previousCursor = this.viewer.canvas.style.cursor; this.viewer.canvas.style.cursor = 'crosshair';
    let down: Cartesian2 | undefined, moved = false;
    handler.setInputAction((event: { position: Cartesian2 }) => { down = Cartesian2.clone(event.position); moved = false; }, ScreenSpaceEventType.LEFT_DOWN);
    handler.setInputAction((event: { endPosition: Cartesian2 }) => {
      if (down && Cartesian2.distance(down, event.endPosition) > 6) moved = true;
    }, ScreenSpaceEventType.MOUSE_MOVE);
    handler.setInputAction((event: { position: Cartesian2 }) => {
      if (moved || (down && Cartesian2.distance(down, event.position) > 6)) { down = undefined; return; }
      down = undefined;
      if (this.picking !== picking) return;
      const point = this.pickGround(event.position);
      if (!point) { this.progress('此处没有可用表面，请在模型或地面上重新点选'); return; }
      if (picking.kind === 'point') { const callback = picking.pointCallback; this.cancelPicking(); callback?.(point); return; }
      if (picking.points.length >= RAIL_SAFETY_MAX_VERTICES) { this.progress(`最多 ${RAIL_SAFETY_MAX_VERTICES} 个顶点，请完成绘制`); return; }
      picking.points.push(point); this.progress(); this.renderPicking();
    }, ScreenSpaceEventType.LEFT_CLICK);
    handler.setInputAction(() => this.cancelPicking(), ScreenSpaceEventType.RIGHT_CLICK);
    document.addEventListener('keydown', event => {
      if (this.pickHandler !== handler) return;
      if (event.key === 'Escape') { event.preventDefault(); this.cancelPicking(); }
      if ((event.key === 'Backspace' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z'))
        && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) { event.preventDefault(); this.undoPoint(); }
    }, { signal: abort.signal });
    window.addEventListener('blur', () => this.cancelPicking(), { signal: abort.signal });
    this.options.onPickingChange?.(true); this.progress();
  }

  private progress(message?: string): void {
    if (!this.picking) return;
    const points = clone(this.picking.points);
    this.options.onPickProgress?.({ kind: this.picking.kind, points, source: points.at(-1)?.source, message });
  }

  private renderPicking(): void {
    if (this.disposed || this.viewer.isDestroyed()) return;
    for (const entity of [...this.source.entities.values]) if (entity.id.startsWith(`${PREFIX}drawing:`)) this.source.entities.remove(entity);
    const points = this.picking?.points ?? [];
    points.forEach((point, i) => this.source.entities.add({ id: `${PREFIX}drawing:${i}`, position: world(point, 0.1),
      point: { pixelSize: 8, color: Color.WHITE, outlineColor: BLUE, outlineWidth: 2 },
      label: { text: String(i + 1), pixelOffset: new Cartesian2(10, -10), font: '12px sans-serif' },
    }));
    if (points.length > 1) this.source.entities.add({ id: `${PREFIX}drawing:line`,
      polyline: { positions: points.map(p => world(p, 0.1)), width: 2, material: BLUE, clampToGround: false },
    });
    this.requestRender();
  }

  private pickGround(screen: Cartesian2): RailSafetyPick | undefined {
    if (!this.context.canView || !this.context.active) return;
    // Never use generic depth picking: it can return this module's own translucent regions.
    const previousShow = this.source.show;
    try {
      this.source.show = false;
      this.viewer.scene.requestRender();
      // The host's depth picker must see the hidden state in a fresh frame,
      // not the previous frame containing our station markers and support lines.
      this.viewer.render();
      const picked = this.options.pickPosition?.(screen);
      if (picked && positionValid(picked) && ['model', 'terrain', 'ellipsoid'].includes(picked.source)) return { ...picked };
    } catch { /* Ground fallback remains explicitly labelled and is not survey verification. */ }
    finally { this.source.show = previousShow; this.requestRender(); }
    const { scene, camera } = this.viewer;
    const ellipsoid = scene.globe?.ellipsoid;
    let point: Cartesian3 | undefined;
    let source: RailSafetyPick['source'] = 'ellipsoid';
    const ray = camera.getPickRay(screen);
    if (ray && scene.globe?.show) {
      point = scene.globe.pick(ray, scene);
      if (point && !(scene.terrainProvider instanceof EllipsoidTerrainProvider)) source = 'terrain';
    }
    if (!point) point = camera.pickEllipsoid(screen, ellipsoid);
    if (!point || ![point.x, point.y, point.z].every(Number.isFinite)) return;
    const cartographic = Cartographic.fromCartesian(point, ellipsoid);
    if (!cartographic) return;
    const result = { longitude: CesiumMath.toDegrees(cartographic.longitude), latitude: CesiumMath.toDegrees(cartographic.latitude), height: cartographic.height, source };
    return positionValid(result) ? result : undefined;
  }

  private requestRender(): void { if (!this.viewer.isDestroyed()) this.viewer.scene.requestRender(); }
}
