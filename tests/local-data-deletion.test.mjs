import assert from 'node:assert/strict';
import test, { before, after, afterEach } from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const original = { window: globalThis.window, localStorage: globalThis.localStorage, document: globalThis.document };
let directory, ThreeDReport, ReportComposer, ElectronicSandTable;
before(async () => {
  await mkdir('tmp', { recursive: true });
  directory = await mkdtemp(join(resolve('tmp'), 'local-deletion-'));
  await build({ stdin: { contents: 'export { ThreeDReport } from "./src/threeDReport.ts"; export { ReportComposer } from "./src/reportComposer.ts"; export { ElectronicSandTable } from "./src/electronicSandTable.ts";', resolveDir: process.cwd(), loader: 'ts' }, outfile: join(directory, 'fixture.mjs'), bundle: true, platform: 'node', format: 'esm', packages: 'external', loader: { '.css': 'empty' } });
  ({ ThreeDReport, ReportComposer, ElectronicSandTable } = await import(pathToFileURL(join(directory, 'fixture.mjs')).href));
});
afterEach(() => { for (const [key, value] of Object.entries(original)) { if (value === undefined) Reflect.deleteProperty(globalThis, key); else globalThis[key] = value; } });
after(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

function reportFixture() {
  const slides = ['one', 'two'].map(id => ({ id, title: id, annotations: [{ id: `${id}-annotation` }], media: { type: 'image', source: `data:image/png;base64,${id}`, name: id }, elements: [{ id: `${id}-image`, type: 'image', source: `data:image/png;base64,${id}` }, { id: `${id}-video`, type: 'video' }] }));
  const saved = new Map(), messages = [], released = [], rendered = [], cancelled = [], saveLabel = { textContent: '' }; let fail = false;
  globalThis.window = { confirm: () => true, clearTimeout(id) { cancelled.push(id); }, setTimeout: () => 84 };
  globalThis.document = { getElementById: () => saveLabel };
  globalThis.localStorage = { setItem(key, value) { if (fail) throw new Error('quota'); saved.set(key, value); } };
  const owner = Object.assign(Object.create(ThreeDReport.prototype), { document: { version: 2, title: '工程汇报', updatedAt: 'before', slides }, selectedSlideId: 'one', activeStorageKey: 'report-test', persistTimer: 42, presenting: false,
    toast(message, error) { messages.push({ message, error }); }, releaseLocalVideo(id) { released.push(id); }, composer: { releaseTransientMediaForElements(elements) { released.push(...elements.map(x => x.id)); } }, renderAll() { rendered.push('all'); }, renderEditor() { rendered.push('editor'); } });
  return { owner, slides, saved, messages, released, rendered, cancelled, saveLabel, fail(value) { fail = value; } };
}
for (const operation of ['page', 'annotation', 'media']) {
  test(`report ${operation} deletion commits embedded media and data before changing the page and keeps prior draft on failure`, () => {
    const f = reportFixture(), before = structuredClone(f.owner.document);
    const remove = () => operation === 'page' ? f.owner.deleteSelected() : operation === 'annotation' ? f.owner.removeAnnotation('one-annotation') : f.owner.clearMedia();
    f.fail(true); remove();
    assert.deepEqual(f.owner.document, before); assert.equal(f.owner.selectedSlideId, 'one'); assert.equal(f.owner.persistTimer, 42);
    assert.deepEqual(f.cancelled, []); assert.deepEqual(f.released, []); assert.deepEqual(f.rendered, []); assert.equal(f.saved.size, 0);
    assert.equal(f.messages[0].error, true); assert.match(f.saveLabel.textContent, /原数据已保留/);
    f.fail(false); remove();
    const after = f.owner.document;
    assert.deepEqual(JSON.parse(f.saved.get('report-test')), after, 'opening a fresh page cannot restore deleted embedded images or annotations');
    assert.deepEqual(after.slides.find(x => x.id === 'two'), before.slides[1]); assert.equal(f.owner.persistTimer, undefined); assert.deepEqual(f.cancelled, [42]);
    if (operation === 'page') { assert.deepEqual(after.slides.map(x => x.id), ['two']); assert.equal(f.owner.selectedSlideId, 'two'); assert.deepEqual(f.released, ['one', 'one-image', 'one-video']); }
    if (operation === 'annotation') { assert.deepEqual(after.slides[0].annotations, []); assert.deepEqual(after.slides[0].media, before.slides[0].media); assert.deepEqual(f.released, []); }
    if (operation === 'media') { assert.deepEqual(after.slides[0].media, { type: 'none', source: '', name: '' }); assert.deepEqual(f.released, ['one']); }
  });
}
test('report canvas element deletion uses the same durable commit before releasing its video URL or selection', () => {
  const f = reportFixture(), before = structuredClone(f.owner.document), released = []; let refreshed = 0;
  const composer = Object.assign(Object.create(ReportComposer.prototype), { selectedElementId: 'one-image', host: { getSlide: () => f.owner.selectedSlide(), removeElement: id => f.owner.removeOverlayElement(id), changed() { throw new Error('deletion must not use delayed persistence'); } }, releaseTransientVideo(id) { released.push(id); }, refresh() { refreshed++; } });
  f.fail(true); composer.deleteSelected();
  assert.deepEqual(f.owner.document, before); assert.equal(composer.selectedElementId, 'one-image'); assert.deepEqual(released, []); assert.equal(refreshed, 0);
  f.fail(false); composer.deleteSelected();
  assert.deepEqual(f.owner.document.slides[0].elements.map(x => x.id), ['one-video']); assert.equal(composer.selectedElementId, 'one-video'); assert.deepEqual(released, ['one-image']); assert.equal(refreshed, 1);
  assert.deepEqual(JSON.parse(f.saved.get('report-test')), f.owner.document);
});
test('ordinary report edits still use deferred persistence', () => {
  const f = reportFixture(); f.owner.persist();
  assert.equal(f.owner.persistTimer, 84); assert.equal(f.saved.size, 0); assert.equal(f.saveLabel.textContent, '正在保存…');
});
test('sand-table viewpoint deletion retains tour and UI state when storage fails and commits before successful scene changes', () => {
  const viewpoints = [{ id: 'one', name: '第一视点' }, { id: 'two', name: '第二视点' }], saved = new Map(), statuses = [], actions = []; let fail = true;
  globalThis.localStorage = { setItem(key, value) { if (fail) throw new Error('quota'); saved.set(key, value); actions.push('persist'); } };
  const owner = Object.assign(Object.create(ElectronicSandTable.prototype), { disposed: false, viewpoints, storageKey: 'viewpoints', tourIndex: 1,
    setStatus(message) { statuses.push(message); }, logIsolatedError() {}, stopTour() { actions.push('stop'); }, renderViewpoints() { actions.push('render'); }, renderTourState() { actions.push('tour'); }, notifyOverview() { actions.push('notify'); } });
  owner.deleteViewpoint('one'); assert.equal(owner.viewpoints, viewpoints); assert.equal(owner.tourIndex, 1); assert.deepEqual(actions, []); assert.match(statuses.at(-1), /原视点已保留/);
  fail = false; owner.deleteViewpoint('one'); assert.deepEqual(owner.viewpoints, [viewpoints[1]]); assert.equal(owner.tourIndex, 0); assert.equal(actions[0], 'persist'); assert.deepEqual(JSON.parse(saved.get('viewpoints')), owner.viewpoints);
  actions.length = 0; owner.deleteViewpoint('two'); assert.deepEqual(owner.viewpoints, []); assert.deepEqual(actions, ['persist', 'stop', 'render', 'tour', 'notify']); assert.deepEqual(JSON.parse(saved.get('viewpoints')), []);
});
