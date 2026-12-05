import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = ts.createSourceFile('main.ts', await readFile(new URL('../src/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const names = ['applyBasemapVisibility', 'cacheBasemapLayer', 'cacheDynamicBasemap', 'setBasemap',
  'replaceLocalImagery', 'clearLocalImagery', 'refreshPresentationBasemapOptions', 'changePresentationBasemap', 'setPresentationBasemapOpen'];
const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
assert.equal(functions.length, names.length);
const code = ts.transpileModule(functions.map(node => node.getText(source)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function fixture() {
  return new Function(`
    const basemapLayers = new Map(), tileImageryReleasePatched = true, digitalTwinSyncReady = false;
    let activeBasemapKey = 'street', presentationBasemapKey, localImagery, customBasemapSignature, selection;
    const kinds = ['street','satellite','custom','local','none'];
    const $ = () => ({ options: kinds.map(value => ({ value, label: value })) });
    const scenePresentation = { setBasemapOptions: (value, options) => { selection = { value, options: options.map(o => o.value) }; } };
    const viewer = { scene: { requestRender() {} }, imageryLayers: {
      addImageryProvider(provider) { return { imageryProvider: provider, show: true, alpha: 1, isDestroyed: () => false }; }
    } };
    const UrlTemplateImageryProvider = class { constructor(config) { this.url = config.url; } };
    const UnavailableMapTileDiscardPolicy = class {}, monitorBasemap = p => p, savedCustomBasemap = () => null;
    const retireBasemapLayer = (_layer, dispose) => dispose?.();
    ${code}
    return { setBasemap, changePresentationBasemap, setPresentationBasemapOpen, replaceLocalImagery, clearLocalImagery, basemapLayers,
      workbench: () => activeBasemapKey, selection: () => selection,
      visible: () => [...basemapLayers].filter(([, layer]) => layer.show && layer.alpha === 1).map(([key]) => key) };
  `)();
}

test('display defaults to Esri, reuses providers and leaves the saved workbench basemap in control after exit', () => {
  const f = fixture();
  f.setPresentationBasemapOpen(true);
  const satellite = f.basemapLayers.get('satellite');
  assert.equal(satellite.imageryProvider.url, '/__basemap/esri/{z}/{y}/{x}');
  assert.deepEqual(f.visible(), ['satellite']);
  assert.deepEqual(f.selection().options, ['street', 'satellite', 'none']);
  f.setBasemap('none'); // project view finishes restoring after display opened
  assert.deepEqual(f.visible(), ['satellite']);
  for (const kind of ['street', 'none', 'satellite']) {
    f.changePresentationBasemap(kind);
    assert.equal(f.selection().value, kind);
    assert.deepEqual(f.visible(), kind === 'none' ? [] : [kind]);
    assert.equal(f.workbench(), 'none');
  }
  assert.equal(f.basemapLayers.get('satellite'), satellite);
  f.setPresentationBasemapOpen(false);
  assert.deepEqual(f.visible(), []);
});

test('a local imagery restore or removal updates the display options without overriding a chosen map', () => {
  const f = fixture();
  f.setPresentationBasemapOpen(true);
  f.changePresentationBasemap('street');
  let disposed = 0;
  f.replaceLocalImagery({ provider: {}, dispose: () => ++disposed });
  assert.deepEqual(f.visible(), ['street']);
  assert.equal(f.workbench(), 'local');
  assert.ok(f.selection().options.includes('local'));
  f.changePresentationBasemap('local');
  assert.deepEqual(f.visible(), ['local']);
  f.setBasemap('street');
  f.clearLocalImagery();
  assert.equal(disposed, 1);
  assert.equal(f.selection().value, 'satellite');
  assert.ok(!f.selection().options.includes('local'));
  assert.deepEqual(f.visible(), ['satellite']);
  f.setPresentationBasemapOpen(false);
  assert.deepEqual(f.visible(), ['street']);
});
