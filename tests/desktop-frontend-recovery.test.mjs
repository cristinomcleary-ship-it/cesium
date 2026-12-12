import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { SceneMode } from 'cesium';

// Exercise the workbench methods without starting the desktop or opening its stores.
const source = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
function evaluate(code, values = {}, imports = {}) {
  const { code: compiled } = transformSync(code, { loader: 'ts', format: 'cjs', target: 'node24', logLevel: 'silent' });
  const module = { exports: {} };
  new Function('module', 'require', ...Object.keys(values), compiled)(module, name => imports[name] ?? {}, ...Object.values(values));
  return module.exports;
}
const main = source('main.ts');
function section(start, end) {
  const from = main.indexOf(start), to = main.indexOf(end, from + 1);
  assert.ok(from >= 0 && to > from, 'main.ts section ' + start);
  return main.slice(from, to);
}
const once = () => new Promise(resolve => setImmediate(resolve));

function workspace() {
  let scans = 0;
  const { ManagementWorkspace } = evaluate(source('managementWorkspace.ts'), {}, {
    './sceneDisplayResources': {
      sceneMachineryResources(_project, resources, allowed) {
        scans++;
        return allowed ? resources.map(record => ({ machinery: {}, record })) : [];
      },
    },
  });
  const owner = Object.assign(Object.create(ManagementWorkspace.prototype), {
    session: { userId: 'alice', permissions: ['models'] },
    data: { projectId: 'safety:project', revision: 1, members: [{ id: 'alice', active: true }],
      collections: { resources: Array.from({ length: 50 }, (_, i) => ({ id: String(i) })) } },
    machinery: {}, safety: { getManagementResourceAccess: () => ({ models: true }) },
  });
  return { owner, scans: () => scans };
}

test('Gaussian read, write, local import and engineering-model editing use independent grants', () => {
  const { owner } = workspace();
  const edits = [], messages = [];
  const actions = evaluate(section('function canEditModel(', 'function canEditPhotogrammetry(')
    + section('function openModelAppearance(', 'function locateImport(')
    + 'export { beginModelEditing, openModelAppearance };', {
    managementWorkspace: owner, modelEditor: { beginEditing: id => edits.push(id), endEditing() {} },
    modelAppearancePanel: { open: ({ id }) => edits.push(id), close() {} }, getModelAppearance: () => ({}),
    toast: message => messages.push(message), modelLoadBusy: false, isImportAllowed: () => true, isImportDisplayed: () => true,
    videoModelOverlay: null, photogrammetryEditor: null, surfaceEdits: null, engineeringComponents: null,
  });
  const edit = () => {
    actions.beginModelEditing({ id: 'position', kind: 'Model' });
    actions.openModelAppearance({ id: 'appearance', kind: 'Model' });
  };
  assert.deepEqual(owner.getGaussianSplatContext(), { projectId: 'safety:project', actorId: 'alice', canEdit: false, canImportLocal: false });
  edit(); assert.deepEqual(edits, []); assert.equal(messages.length, 2);
  owner.session.permissions.push('resource');
  assert.equal(owner.getGaussianSplatContext().canEdit, true);
  assert.equal(owner.getGaussianSplatContext().canImportLocal, false);
  edit(); assert.deepEqual(edits, []);
  owner.session.permissions.push('admin');
  assert.equal(owner.getGaussianSplatContext().canImportLocal, true);
  edit(); assert.deepEqual(edits, ['position', 'appearance']);
  for (const tasks of [[], ['restricted']]) {
    owner.data.members[0].taskIds = tasks;
    assert.equal(owner.getGaussianSplatContext(), null);
  }
  delete owner.data.members[0].taskIds;
  owner.session.permissions = ['admin', 'resource'];
  assert.equal(owner.getGaussianSplatContext(), null);
  assert.equal(owner.canEditSceneLibraryModels(), false);
  owner.session.permissions.push('models');
  owner.data.projectId = 'other';
  assert.equal(owner.getGaussianSplatContext(), null);
  assert.equal(owner.canEditSceneLibraryModels(), false);
});

test('25 inactive model contacts read one permission scope and one directory, with no equipment scan', () => {
  const { owner, scans } = workspace();
  const { ModelContactOcclusionController } = evaluate(source('modelContactOcclusion/controller.ts'), {}, { cesium: { SceneMode } });
  let scopes = 0, directories = 0;
  const instances = Array.from({ length: 25 }, (_, index) => ({
    id: 'model-' + index, url: '/fixture/' + index, model: { isDestroyed: () => false },
  }));
  const controller = new ModelContactOcclusionController({
    viewer: { scene: { preUpdate: { addEventListener: () => () => {} } } },
    storage: new Map(),
    getContext() { scopes++; const scope = owner.getWorkbenchSceneContext(); return scope.canView ? scope : null; },
    getInstances() { directories++; return instances; },
    getTargets: () => assert.fail('disabled contacts should not inspect targets'),
  });
  controller.synchronize();
  scopes = directories = 0;
  controller.synchronize();
  assert.deepEqual([scopes, directories, scans()], [1, 1, 0]);
  assert.equal(controller.entries.size, 25);
  instances.pop(); controller.synchronize(); assert.equal(controller.entries.size, 24);
  const state = owner.getWorkbenchMachineryState();
  assert.equal(state.resources.length, 50);
  assert.equal(owner.getWorkbenchMachineryState().resources, state.resources);
  assert.equal(scans(), 1);
  owner.data.revision++;
  assert.notEqual(owner.getWorkbenchMachineryState().resources, state.resources);
  assert.equal(scans(), 2);
  owner.session.permissions = [];
  controller.synchronize();
  assert.equal(controller.entries.size, 0);
  assert.equal(owner.getWorkbenchMachineryState().records.length, 0);
  controller.dispose();
});

test('display camera readiness follows the requested layer and account, independently of video restoration', () => {
  const ready = evaluate(section('function presentationDataReady(', 'function focusPresentationView(') +
    `export function check(view, catalogue, account, models) {
       scenePresentationReady = catalogue; recordingContextPending = !account; sceneModelsReady = models;
       return presentationDataReady(view);
     }`, { scenePresentationReady: false, recordingContextPending: true, sceneModelsReady: false });
  for (const view of ['pipelines', 'machinery', 'overview']) {
    assert.equal(ready.check(view, true, false, true), false);
    assert.equal(ready.check(view, false, true, true), false);
    assert.equal(ready.check(view, true, true, false), view !== 'overview');
    assert.equal(ready.check(view, true, true, true), true);
  }
});

function gisFixture() {
  const controls = new Map(), imports = [], resources = new Set(), notices = [];
  let project = 'alice', release, saves = 0, flights = 0, destroyed = 0, dispose;
  const gate = new Promise(resolve => { release = resolve; });
  const $ = selector => {
    if (!controls.has(selector)) controls.set(selector, { addEventListener(name, fn) { this[name] = fn; } });
    return controls.get(selector);
  };
  const viewer = {
    scene: { mode: SceneMode.SCENE3D }, canvas: new EventTarget(), isDestroyed: () => false,
    camera: { moveStart: { addEventListener: () => () => {} } },
    dataSources: {
      add(source) { resources.add(source); },
      remove(source) { if (!resources.delete(source)) return false; source.destroy(); return true; },
    },
    flyTo: () => { flights++; },
  };
  const library = { catalogueReady: Promise.resolve(), save: async () => { saves++; } };
  const display = { isOpen: false };
  const handlers = evaluate(section('let workbenchNavigationGeneration =', 'let requestedMachineryRecord:')
    + section('let gisImport:', '$("#clearAll").addEventListener')
    + 'export { reserveImportCamera };', {
    $, viewer, imports, SceneMode, scenePresentation: display, managementWorkspace: null, videoModelOverlay: null,
    onPageDispose(fn) { dispose = fn; }, projectLibrary: library, getSceneLibraryContextKey: () => project,
    selectedGis: { name: 'fixture.kml' }, setStatus() {}, toast(message) { notices.push(message); },
    KmlDataSource: { load: async () => { await gate; return { destroy() { destroyed++; } }; } },
    addImport(name, kind, resource, id) { imports.push({ name, kind, resource, id }); return id; },
    applyImportDisplay() {}, cacheGisBoundingSphere() {}, isImportDisplayed: () => true,
  });
  return { viewer, library, release, display, notices, handlers, setActor: value => { project = value; }, dispose,
    stats: () => [saves, resources.size, imports.length, destroyed, flights], load: $('#loadGis'), cancel: $('#cancelGis') };
}

test('GIS duplicate clicks publish once and a newer gesture, presentation or account supersedes late camera work', async () => {
  const fixture = gisFixture();
  const pending = fixture.load.click();
  await fixture.load.click();
  assert.equal(fixture.load.disabled, true);
  fixture.viewer.canvas.dispatchEvent(new Event('wheel'));
  fixture.release(); await pending;
  assert.deepEqual(fixture.stats(), [1, 1, 1, 0, 0]);
  assert.equal(fixture.load.disabled, false);
  const previous = fixture.handlers.reserveImportCamera(), current = fixture.handlers.reserveImportCamera();
  assert.equal(previous(), false); assert.equal(current(), true);
  fixture.display.isOpen = true;
  assert.equal(current(), false);
  fixture.display.isOpen = false;
  fixture.setActor('bob');
  assert.equal(current(), false);
  fixture.dispose();
});

test('GIS cancellation and save errors release temporary resources and the next import works', async () => {
  const fixture = gisFixture();
  const pending = fixture.load.click();
  await once(); fixture.cancel.click(); fixture.release(); await pending;
  assert.deepEqual(fixture.stats(), [0, 0, 0, 1, 0]);
  const save = fixture.library.save;
  fixture.library.save = async () => { throw new Error('disk full'); };
  await fixture.load.click();
  assert.match(fixture.notices.at(-1), /disk full/);
  assert.deepEqual(fixture.stats(), [0, 0, 0, 2, 0]);
  fixture.library.save = save;
  await fixture.load.click();
  assert.deepEqual(fixture.stats(), [1, 1, 1, 2, 1]);
  fixture.dispose();
});

test('GIS rejects a result that completes after an account switch', async () => {
  const fixture = gisFixture();
  const pending = fixture.load.click();
  await once(); fixture.setActor('bob'); fixture.release(); await pending;
  assert.deepEqual(fixture.stats(), [0, 0, 0, 1, 0]);
  fixture.dispose();
});
