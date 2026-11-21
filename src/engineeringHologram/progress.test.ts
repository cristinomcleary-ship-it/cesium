import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Color, ColorBlendMode, Matrix4 } from 'cesium';
import { createEngineeringModelBindings, parseEngineeringCatalog, parseEngineeringStructure } from '../engineeringComponents/catalog.ts';
import { DEFAULT_PROGRESS_APPEARANCE } from '../engineeringComponents/progressRenderAdapter.ts';
import { syntheticHologramFixture } from './fixtures.ts';
import { measureHologramGeometry } from './measurements.ts';
import { HologramScene } from './scene.ts';
import { defaultHologramDisplay, type EngineeringHologramProgress } from './types.ts';
registerHooks({ load(url, context, nextLoad) { return url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: '' } : nextLoad(url, context); } });
const { ConstructionProgressController } = await import('../constructionProgress/controller.ts');
const { EngineeringHologramController } = await import('./controller.ts');
const fingerprint = 'a'.repeat(64);
const event = () => ({ listeners: new Set<() => void>(), addEventListener(callback: () => void) { this.listeners.add(callback); return () => this.listeners.delete(callback); } });
function fixture() {
  const source = syntheticHologramFixture(), catalog = parseEngineeringCatalog(source.catalog, { assetFingerprint: fingerprint });
  const bindings = createEngineeringModelBindings(catalog, source.raw, { unitId: 'TEST' });
  const prepared = { bytes: source.bytes, structure: parseEngineeringStructure(source.structure, catalog), bindings, geometry: measureHologramGeometry(source.bytes, source.raw, bindings, 'b'.repeat(64)) };
  const model = () => {
    const nodes = new Map([...prepared.geometry.components.values()].map(item => [item.nodeName, { originalMatrix: Matrix4.clone(item.originalMatrix), matrix: Matrix4.clone(item.originalMatrix), show: true }]));
    return { ready: true, destroyed: false, isDestroyed() { return this.destroyed; }, destroy() { this.destroyed = true; },
      modelMatrix: Matrix4.clone(Matrix4.IDENTITY), scale: 1, maximumScale: undefined, minimumPixelSize: 0, activeAnimations: { length: 0 },
      show: true, color: Color.CYAN.withAlpha(.5), colorBlendMode: ColorBlendMode.MIX, colorBlendAmount: .75,
      getNode(name: string) { return nodes.get(name); }, update() {},
      _sceneGraph: { components: { transform: Matrix4.clone(Matrix4.IDENTITY) }, axisCorrectionMatrix: Matrix4.clone(Matrix4.IDENTITY),
        _runtimeNodes: source.raw.nodes.map((_node, index) => ({ _id: index, children: [], runtimePrimitives: [] })) } };
  };
  const original = model(), copy = model(), nativeUpdate = copy.update;
  const preUpdate = event(), postRender = event(), preRender = event();
  const viewer = { isDestroyed: () => false, scene: { preUpdate, postRender, preRender, requests: 0, requestRender() { this.requests++; }, primitives: { remove(item: typeof copy) { assert.equal(item.update, nativeUpdate, 'adapter detaches before copy destruction'); item.destroy(); return true; } } }, dataSources: { add: async (item: unknown) => item, remove: () => true } };
  const scene = new (HologramScene as unknown as new(...args: any[]) => HologramScene)(viewer, original, prepared, copy);
  const config = { ...defaultHologramDisplay(), opacity: .65, wireframe: false }; scene.setDisplay(config);
  const progress: EngineeringHologramProgress = { projectId: 'P', modelScopeId: 'S', assetFingerprint: fingerprint, modelRevision: catalog.revision,
    enabled: true, source: 'current', appearance: { ...DEFAULT_PROGRESS_APPEARANCE }, components: [{ componentId: 'pile', status: 'inProgress' }, { componentId: 'column', status: 'completed' }] };
  return { scene, original, copy, nativeUpdate, viewer, preUpdate, postRender, preRender, config, progress, catalog };
}

test('business context uses only the selected current/history entity and clears unavailable history without fallback', () => {
  const e = fixture(), controller = Object.create(ConstructionProgressController.prototype) as any;
  const binding = { context: { projectId: 'P', actorId: 'actor' }, instance: { id: 'instance', model: e.original }, catalog: e.catalog, externalEnabled: true };
  const current = { scope: { scopeId: 'S', assetFingerprint: fingerprint, modelRevision: e.catalog.revision }, components: e.progress.components };
  Object.assign(controller, { options: { engineering: { businessBinding: binding } }, key: JSON.stringify(['P', 'actor', 'instance', fingerprint]), current,
    scopes: { capabilities: { read: true } }, panel: { effectScope: 'instance', appearance: { ...DEFAULT_PROGRESS_APPEARANCE } }, mode: 'current', effectEnabled: true, suspensions: 0, unitId: '' });
  assert.equal(controller.businessContext.progress.components, current.components); assert.equal(controller.businessContext.progress.enabled, true);
  e.original.show = false; assert.equal(controller.businessContext.progress.enabled, true, 'independent copy is not tied to source show');
  controller.mode = 'history'; assert.deepEqual(controller.businessContext.progress.components, []); assert.equal(controller.businessContext.progress.enabled, false);
  controller.snapshot = { scopes: [{ ...current, scope: { ...current.scope, scopeId: 'OTHER' } }] }; assert.deepEqual(controller.businessContext.progress.components, []);
  const historical = { ...current, components: [{ componentId: 'pile', status: 'pending' }, { componentId: 'column', status: 'pending' }] };
  controller.snapshot = { scopes: [historical] }; assert.equal(controller.businessContext.progress.components, historical.components); assert.equal(controller.businessContext.progress.source, 'history');
  controller.snapshot = { scopes: [{ ...historical, scope: { ...historical.scope, assetFingerprint: 'other' } }] }; assert.equal(controller.businessContext.progress.enabled, false); assert.deepEqual(controller.businessContext.progress.components, []);
  controller.mode = 'current'; controller.panel.effectScope = 'unit'; assert.equal(controller.businessContext.progress.enabled, false);
  controller.unitId = 'TEST'; assert.equal(controller.businessContext.progress.effectUnitId, 'TEST'); assert.equal(controller.businessContext.progress.enabled, true);
  controller.suspensions = 1; assert.equal(controller.businessContext.progress.enabled, false); controller.suspensions = 0; binding.externalEnabled = false; assert.equal(controller.businessContext.progress.enabled, false);
  binding.externalEnabled = true; controller.effectEnabled = false; assert.equal(controller.businessContext.progress.enabled, false);
  controller.scopes.capabilities.read = false; assert.equal(controller.businessContext, null); e.scene.dispose();
});

test('verified copy receives all three states and opacity without touching original model or rebuilding unchanged display', () => {
  const e = fixture(), sourceMatrix = Matrix4.toArray(e.original.modelMatrix), sourceColor = Color.clone(e.original.color), originalUpdate = e.original.update;
  e.scene.setProgress(e.progress); assert.equal(e.scene.progressStats.active, true); assert.equal(e.scene.progressStats.adapter?.enabled, true);
  assert.ok(Color.equals(e.copy.color, Color.WHITE.withAlpha(.65))); assert.equal(e.copy.colorBlendMode, ColorBlendMode.HIGHLIGHT);
  const adapter = (e.scene as any).progressAdapter, states = adapter.states;
  assert.equal(states.get('pile').status, 'inProgress'); assert.equal(states.get('column').status, 'completed');
  const count = e.viewer.scene.requests; e.scene.setProgress({ ...e.progress, appearance: { ...e.progress.appearance } }); assert.equal(e.viewer.scene.requests, count);
  const next = { ...e.progress, components: [{ componentId: 'pile', status: 'completed' as const }, { componentId: 'column', status: 'pending' as const }] };
  e.scene.setProgress(next); assert.equal(states.get('pile').status, 'completed'); assert.equal(states.get('column').status, 'pending');
  e.scene.setDisplay({ ...e.config, opacity: .3 }); assert.equal(e.copy.color.alpha, .3); assert.equal(e.scene.progressStats.adapter?.appearance.pendingOpacity, .35);
  assert.deepEqual(Matrix4.toArray(e.original.modelMatrix), sourceMatrix); assert.ok(Color.equals(e.original.color, sourceColor)); assert.equal(e.original.update, originalUpdate);
  e.scene.setProgress({ ...next, enabled: false }); assert.equal(e.scene.progressStats.adapter, undefined); assert.ok(Color.equals(e.copy.color, Color.CYAN.withAlpha(.3))); assert.equal(e.copy.update, e.nativeUpdate); e.scene.dispose();
});

test('history clear and unit exclusion restore ordinary hologram; own visibility and suspension pause only the copy', () => {
  const e = fixture(); e.scene.setProgress(e.progress); e.scene.setDisplay({ ...e.config, visible: false }); assert.equal(e.scene.progressStats.adapter?.enabled, false);
  e.scene.setDisplay(e.config); assert.equal(e.scene.progressStats.adapter?.enabled, true); e.scene.setSuspended(true); assert.equal(e.scene.progressStats.adapter?.enabled, false);
  e.scene.setSuspended(false); assert.equal(e.scene.progressStats.adapter?.enabled, true);
  e.scene.setProgress({ ...e.progress, effectUnitId: 'OTHER' }); assert.equal(e.scene.progressStats.adapter, undefined); assert.match(e.scene.progressStats.reason, /范围/); assert.ok(Color.equals(e.copy.color, Color.CYAN.withAlpha(.65)));
  e.scene.setProgress({ ...e.progress, source: 'history', components: [], enabled: false }); assert.equal(e.scene.progressStats.active, false); assert.match(e.scene.progressStats.reason, /历史/);
  e.scene.setProgress({ ...e.progress, source: 'history' }); assert.equal(e.scene.progressStats.active, true);
  e.scene.dispose(); assert.equal(e.scene.progressStats.adapter, undefined); assert.equal(e.copy.destroyed, true); assert.equal(e.preUpdate.listeners.size, 0); assert.equal(e.postRender.listeners.size, 0); assert.equal(e.preRender.listeners.size, 0); assert.equal(e.original.destroyed, false);
});

test('missing, duplicate or invalid states fail closed and never retain stale or default pending values', () => {
  for (const components of [[{ componentId: 'pile', status: 'completed' }], [{ componentId: 'pile', status: 'completed' }, { componentId: 'pile', status: 'pending' }], [{ componentId: 'pile', status: 'bad' }, { componentId: 'column', status: 'completed' }]]) {
    const e = fixture(); e.scene.setProgress(e.progress); e.scene.setProgress({ ...e.progress, components } as EngineeringHologramProgress);
    assert.equal(e.scene.progressStats.active, false); assert.ok(e.scene.progressStats.error); assert.ok(Color.equals(e.copy.color, Color.CYAN.withAlpha(.65))); assert.equal(e.copy.update, e.nativeUpdate);
    e.scene.setProgress(e.progress); assert.equal(e.scene.progressStats.active, false, 'failure requires an explicit unified off/on');
    e.scene.setProgress({ ...e.progress, enabled: false }); e.scene.setProgress(e.progress); assert.equal(e.scene.progressStats.active, true); e.scene.dispose();
  }
});

test('asynchronous adapter failure restores cyan and detaches; only an explicit off/on rearms it', () => {
  const e = fixture(); e.scene.setProgress(e.progress); const adapter = (e.scene as any).progressAdapter;
  adapter.fail(new Error('synthetic GPU failure')); assert.equal(e.scene.progressStats.active, false); assert.match(e.scene.progressStats.reason, /synthetic GPU failure/);
  assert.ok(Color.equals(e.copy.color, Color.CYAN.withAlpha(.65))); assert.equal(e.copy.update, e.nativeUpdate); assert.equal(e.preUpdate.listeners.size, 0);
  e.scene.setProgress(e.progress); assert.equal(e.scene.progressStats.active, false);
  e.scene.setProgress({ ...e.progress, enabled: false }); e.scene.setProgress(e.progress); assert.equal(e.scene.progressStats.active, true); e.scene.dispose();
});

test('hologram controller rejects foreign project/scope/asset/revision and refreshes a later render failure message', () => {
  const e = fixture(), controller = Object.create(EngineeringHologramController.prototype) as any;
  const binding = { projectId: 'P', modelScopeId: 'S', assetFingerprint: fingerprint, instanceId: 'I', model: e.original, canView: true, canEdit: true, progress: e.progress };
  let refreshed = 0;
  Object.assign(controller, { options: { getBinding: () => binding }, binding, scene: e.scene, resource: { projectId: 'P', scopeId: 'S', assetFingerprint: fingerprint, sourceModelRevision: e.catalog.revision }, panel: { open: true }, refresh: () => { refreshed++; controller.renderedProgressMessage = e.scene.progressStats.reason; } });
  controller.synchronize(); assert.equal(e.scene.progressStats.active, true);
  for (const [key, value] of Object.entries({ projectId: 'OTHER', modelScopeId: 'OTHER', assetFingerprint: 'OTHER', modelRevision: 'OTHER' })) {
    binding.progress = { ...e.progress, [key]: value }; controller.synchronize(); assert.equal(e.scene.progressStats.active, false); assert.match(controller.message, /不匹配/);
  }
  binding.progress = e.progress; controller.synchronize(); const before = refreshed;
  (e.scene as any).progressAdapter.fail(new Error('late-render-failure')); controller.synchronize(); assert.ok(refreshed > before); assert.match(controller.renderedProgressMessage, /late-render-failure/); e.scene.dispose();
});
