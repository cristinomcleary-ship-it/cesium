import { Cartesian3, ClippingPolygonCollection, Matrix4 } from 'cesium';
import { SceneEffectsCoordinator } from '../../src/sceneEffectsCoordinator';
import { isSurfaceEditGlobeClipping } from '../../src/surfaceEditScene';
import { getTemporaryWorksClippingManager } from '../../src/temporaryWorksGlbScene';
import { assertVideoOverlayOccluder, VideoOverlayOcclusion } from '../../src/videoOverlayOcclusion';
import type { ImportRecord } from '../../src/types';
import { surfaceFixture, syntheticSurfaceAssets, viewer, renderFrames } from './surface-edit';

const coordinator = new SceneEffectsCoordinator(), managerOwner = {};
const releases = new Map<string, () => void>();
let imports: ImportRecord[] = [], occluder: VideoOverlayOcclusion | undefined;
let disposed = false;
// Capture at creation, not at disposal: replacing the owned terrain collection
// with another disabled collection must not satisfy the lifetime assertion.
let surfaceTerrain: ClippingPolygonCollection | undefined;
const terrainOwnership = () => ({ captured: !!surfaceTerrain,
  owned: !!surfaceTerrain && isSurfaceEditGlobeClipping(surfaceTerrain),
  sameAsBound: !!surfaceTerrain && !viewer.isDestroyed() && viewer.scene.globe.clippingPolygons === surfaceTerrain,
  destroyed: surfaceTerrain?.isDestroyed() ?? null });
const clipping = (target: { isDestroyed(): boolean; clippingPlanes?: any; clippingPolygons?: any }) => {
  if (target.isDestroyed()) return { destroyed: true, planes: null, polygons: null };
  const plane = target.clippingPlanes, polygon = target.clippingPolygons;
  return { destroyed: false,
    planes: plane ? { enabled: plane.enabled, length: plane.length, destroyed: plane.isDestroyed(),
      distance: plane.length ? plane.get(0).distance : null,
      normal: plane.length ? [plane.get(0).normal.x, plane.get(0).normal.y, plane.get(0).normal.z] : [],
      modelMatrix: Matrix4.toArray(plane.modelMatrix) } : null,
    polygons: polygon ? { enabled: polygon.enabled, length: polygon.length, destroyed: polygon.isDestroyed(), inverse: polygon.inverse,
      positions: polygon.length ? polygon.get(0).positions.map((p: Cartesian3) => [p.x, p.y, p.z]) : [] } : null };
};
const state = () => {
  const { tiles, engineering, renderer } = syntheticSurfaceAssets();
  return { leases: coordinator.leaseCount, imports: imports.map(item => item.id),
    tiles: clipping(tiles), engineering: clipping(engineering), globe: clipping(viewer.scene.globe),
    surface: !tiles.isDestroyed() && !engineering.isDestroyed() ? surfaceFixture.state() : null,
    surfacePrimitives: renderer.getPrimitives().map(p => ({ destroyed: p.isDestroyed(), show: p.show })),
    primitiveCount: viewer.scene.primitives.length, dataSources: viewer.dataSources.length,
    ground: { collision: viewer.scene.screenSpaceCameraController.enableCollisionDetection,
      depthTest: viewer.scene.globe.depthTestAgainstTerrain, translucency: viewer.scene.globe.translucency.enabled,
      frontAlpha: viewer.scene.globe.translucency.frontFaceAlpha, backAlpha: viewer.scene.globe.translucency.backFaceAlpha },
    shaderPresent: !tiles.isDestroyed() && !!tiles.customShader,
    occluder: occluder?.getStatus() ?? null,
    renderErrors: surfaceFixture.errors(), disposed, terrainOwnership: terrainOwnership() };
};
const api = {
  ready: false, failure: '', state, gpu: () => surfaceFixture.gpu(),
  async setupContributions() {
    await surfaceFixture.create('excavation', 'round1-surface', 0);
    surfaceTerrain = viewer.scene.globe.clippingPolygons;
    if (!surfaceTerrain || !isSurfaceEditGlobeClipping(surfaceTerrain)) throw new Error('Missing owned surface terrain collection');
    await surfaceFixture.legacy(true); await renderFrames(6); return state();
  },
  async acquire(id: string) {
    if (releases.has(id)) throw new Error('Duplicate fixture lease');
    releases.set(id, coordinator.acquire());
    await renderFrames(6); return state();
  },
  async release(id: string) {
    const release = releases.get(id); releases.delete(id); release?.(); release?.();
    await renderFrames(8); return state();
  },
  async beginOcclusion() {
    const { tiles } = syntheticSurfaceAssets(); assertVideoOverlayOccluder(tiles);
    occluder = new VideoOverlayOcclusion('synthetic-photography', tiles, viewer.scene);
    const deadline = performance.now() + 30_000;
    do {
      await renderFrames(2); const status = occluder.getStatus();
      if (status.error) throw new Error(status.error);
      if (status.ready) return state();
    } while (performance.now() < deadline);
    throw new Error('Real Cesium occluder coverage did not become ready');
  },
  async endOcclusion() { occluder?.restore(); occluder?.restore(); occluder = undefined; await renderFrames(); return state(); },
  async removeContributions() {
    await surfaceFixture.remove('round1-surface'); await surfaceFixture.legacy(false); return state();
  },
  async deleteImport(id: 'synthetic-engineering' | 'synthetic-photography') {
    const item = imports.find(item => item.id === id); if (!item) throw new Error('Missing synthetic import');
    imports = imports.filter(candidate => candidate !== item);
    viewer.scene.primitives.remove(item.resource);
    await renderFrames(6); return state();
  },
  async disposeOwners() {
    occluder?.restore(); occluder = undefined;
    coordinator.dispose(); coordinator.dispose();
    for (const release of releases.values()) release(); releases.clear();
    syntheticSurfaceAssets().renderer.destroy(); getTemporaryWorksClippingManager(viewer).dispose();
    disposed = true; await renderFrames(4); return state();
  },
  destroyViewer() {
    if (!viewer.isDestroyed()) surfaceFixture.destroy();
    // The retained reference remains observable after Viewer/Globe destruction;
    // do not read scene.globe or collection contents after they are destroyed.
    return { destroyed: viewer.isDestroyed(), errors: surfaceFixture.errors(), terrainDestroyed: surfaceTerrain?.isDestroyed() ?? null };
  },
};
Object.assign(window, { __round1SceneLifecycle: api });
void (async () => {
  const deadline = performance.now() + 60_000;
  while (!surfaceFixture.ready) {
    if (surfaceFixture.failure) throw new Error(surfaceFixture.failure);
    if (performance.now() > deadline) throw new Error('Synthetic assets initialization timed out');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  if (!ClippingPolygonCollection.isSupported(viewer.scene)) throw new Error('BLOCKED: WebGL polygon clipping is unsupported');
  const { tiles, engineering, renderer } = syntheticSurfaceAssets();
  imports = [{ id: 'synthetic-photography', name: '合成摄影', kind: '3D Tiles', resource: tiles, visible: true },
    { id: 'synthetic-engineering', name: '合成构件', kind: 'Model', resource: engineering, visible: true }] as ImportRecord[];
  coordinator.register('managed-clipping', () => getTemporaryWorksClippingManager(viewer).suspend(managerOwner));
  coordinator.register('surface-edit', () => { renderer.setSuspended(true); return () => renderer.setSuspended(false); });
  await renderFrames(6); api.ready = true;
})().catch(error => { api.failure = String(error.stack || error); });
