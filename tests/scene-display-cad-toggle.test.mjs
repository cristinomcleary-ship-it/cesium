import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { viewLayerVisible } from '../src/scenePresentationViews.ts';

const source = ts.createSourceFile('main.ts', await readFile(new URL('../src/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const names = ['applySceneDisplay', 'applyImportDisplay', 'applyPendingCadDisplay', 'isImportDisplayed', 'isImportAllowed', 'isLibraryRecordAllowed'];
const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
assert.equal(functions.length, names.length);
const code = ts.transpileModule(functions.map(node => node.getText(source)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture(presentationView) {
  const calls = [], imports = [], pending = new Map();
  const access = { models: true, files: true, media: true }, overlay = { active: false, refreshResources: () => calls.push('ar') };
  const host = new Function('imports', 'cadLoads', 'videoModelOverlay', 'access', 'calls', 'viewLayerVisible', 'presentationView', `
    let sceneDisplayOverrides = {};
    const publishScenePresentation = () => calls.push('presentation');
    const viewer = { scene: { requestRender: () => calls.push('render') } };
    const managementWorkspace = { getWorkbenchLayerAccess: () => access, setWorkbenchDisplayVisibility: () => calls.push('business') };
    const temporaryWorks = { getDisplayItems: () => [{id: 'temporary', visible: true}], setPlanVisible: () => calls.push('temporary'), refresh: () => calls.push('refresh') };
    const undergroundPipelines = { getDisplayItems: () => [{id: 'pipe', visible: true}], setPlanVisible: () => calls.push('pipeline') };
    const surfaceEdits = { getDisplayItems: () => [{id: 'surface', visible: true}], setPlanVisible: () => calls.push('surface') };
    const markupTools = { setDisplayVisibility: () => calls.push('markup') };
    const modelQualityTrackers = new Map(), videoArFusion = { invalidateProjection: () => calls.push('projection') };
    const modelEditor = { getSelected: () => undefined }, modelAppearancePanel = {};
    let photogrammetryEditor, photogrammetryEditContext;
    ${code}
    return { applySceneDisplay };
  `)(imports, pending, overlay, access, calls, viewLayerVisible, presentationView);
  const cad = { id: 'cad', kind: 'CAD', visible: true, resource: { show: true, geometry: { id: 'resident-gpu' } } };
  const model = { id: 'model', kind: '3D Tiles', visible: true, resource: { show: true } };
  imports.push(cad, model);
  return { ...host, calls, cad, model, pending, overlay, access };
}

test('CAD show/hide retains the loaded resource and does not refresh unrelated scene modules', () => {
  const f = fixture(), resource = f.cad.resource, geometry = resource.geometry;
  for (const visible of [false, true, false, true]) {
    f.calls.length = 0;
    f.applySceneDisplay({ 'layer:cad': visible }, true, { ids: ['layer:cad'] });
    assert.equal(f.cad.resource, resource); assert.equal(resource.geometry, geometry);
    assert.equal(resource.show, visible); assert.equal(f.model.resource.show, true);
    assert.deepEqual(f.calls, ['presentation', 'render']);
  }
});

test('temporary photo visibility remains subordinate to model access and preserves CAD defaults', () => {
  const f = fixture('machinery');
  f.applySceneDisplay({ 'layer:model': false }, true);
  assert.equal(f.model.resource.show, true);
  f.access.models = false;
  f.applySceneDisplay({}, true);
  assert.equal(f.model.resource.show, false);
  assert.equal(f.cad.resource.show, true);
});

test('CAD fast visibility applies current permissions and handles pending resources', () => {
  const f = fixture(); f.access.files = false;
  f.applySceneDisplay({ 'layer:cad': true }, true, { ids: ['layer:cad'] });
  assert.equal(f.cad.resource.show, false);
  f.pending.set('pending', { id: 'pending', visible: false, resource: { show: false }, signal: { aborted: false } });
  f.access.files = true;
  f.applySceneDisplay({ 'layer:pending': true }, true, { ids: ['layer:pending'] });
  assert.equal(f.pending.get('pending').resource.show, true);
  assert.equal(f.pending.get('pending').visible, true);
  f.pending.get('pending').signal.aborted = true;
  f.applySceneDisplay({ 'layer:pending': true }, true, { ids: ['layer:pending'] });
  assert.equal(f.pending.get('pending').resource.show, false);
});

test('evicting a non-CAD preference during a CAD action restores the other scene owners', () => {
  const f = fixture();
  f.applySceneDisplay({ 'layer:model': false, 'markup:note': false, 'machine:crane': false }, true);
  assert.equal(f.model.resource.show, false);
  f.calls.length = 0;
  f.applySceneDisplay({ 'layer:cad': false }, true, { ids: ['layer:cad'] });
  assert.equal(f.cad.resource.show, false);
  assert.equal(f.model.resource.show, true, 'an evicted model override restores its persisted default');
  for (const call of ['pipeline', 'surface', 'temporary', 'refresh', 'markup', 'business']) assert.ok(f.calls.includes(call), call);
});

test('evicting a different CAD preference cannot leave its loaded resource hidden', () => {
  const f = fixture();
  f.model.kind = 'CAD';
  f.applySceneDisplay({ 'layer:model': false }, true);
  assert.equal(f.model.resource.show, false);
  f.calls.length = 0;
  f.applySceneDisplay({ 'layer:cad': false }, true, { ids: ['layer:cad'] });
  assert.equal(f.cad.resource.show, false);
  assert.equal(f.model.resource.show, true, 'the non-target CAD returns to its default after preference eviction');
  assert.ok(f.calls.includes('business'), 'preference removal outside the action requires the complete path');
});

test('unchanged unrelated preferences retain the ordinary CAD fast path', () => {
  const f = fixture();
  f.applySceneDisplay({ 'layer:model': false, 'markup:note': false }, true);
  f.calls.length = 0;
  f.applySceneDisplay({ 'layer:model': false, 'markup:note': false, 'layer:cad': false }, true, { ids: ['layer:cad'] });
  assert.equal(f.cad.resource.show, false); assert.equal(f.model.resource.show, false);
  assert.deepEqual(f.calls, ['presentation', 'render']);
});

test('unexpected added or modified overrides require a complete apply even with CAD action metadata', () => {
  for (const previous of [{}, { 'layer:model': true }]) {
    const f = fixture();
    f.applySceneDisplay(previous, true); f.calls.length = 0;
    f.applySceneDisplay({ 'layer:model': false, 'layer:cad': false }, true, { ids: ['layer:cad'] });
    assert.equal(f.model.resource.show, false);
    assert.ok(f.calls.includes('business'));
  }
});

test('context recovery, labels, mixed groups and unknown resources preserve the complete scene apply path', () => {
  for (const change of [undefined, { ids: ['layer:cad'], labelsChanged: true }, { ids: ['layer:cad', 'layer:model'] }, { ids: ['layer:missing'] }, { ids: [] }]) {
    const f = fixture();
    f.applySceneDisplay({ 'layer:cad': false }, false, change);
    assert.equal(f.cad.resource.show, false);
    for (const call of ['pipeline', 'surface', 'temporary', 'refresh', 'markup', 'business']) assert.ok(f.calls.includes(call), `${call} for ${JSON.stringify(change)}`);
  }
});

test('AR retains ownership even for a CAD-only directory toggle', () => {
  const f = fixture(); f.overlay.active = true;
  f.applySceneDisplay({ 'layer:cad': false }, true, { ids: ['layer:cad'] });
  assert.ok(f.calls.includes('ar')); assert.ok(f.calls.includes('pipeline')); assert.equal(f.cad.resource.show, true);
  f.access.files = false;
  f.applySceneDisplay({ 'layer:cad': true }, true, { ids: ['layer:cad'] });
  assert.equal(f.cad.resource.show, false, 'AR cannot preserve visibility after permission revocation');
});
