import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

let temporary, ManagementStudio, ManagementWorkspace;
before(async () => {
  temporary = await mkdtemp(`${process.cwd()}/.function-center-management-`);
  await build({ stdin: { contents: 'export { ManagementStudio } from "./src/managementStudio.ts"; export { ManagementWorkspace } from "./src/managementWorkspace.ts";', resolveDir: process.cwd(), loader: 'ts' },
    outfile: `${temporary}/fixture.mjs`, bundle: true, platform: 'node', format: 'esm', packages: 'external', loader: { '.css': 'empty' } });
  ({ ManagementStudio, ManagementWorkspace } = await import(pathToFileURL(`${temporary}/fixture.mjs`).href));
});
after(async () => { if (temporary) await rm(temporary, { recursive: true, force: true }); });

function studioFixture({ blocked = false, dirty = false } = {}) {
  const calls = [], nodes = new Map();
  const owner = Object.assign(Object.create(ManagementStudio.prototype), {
    module: 'overview', view: 'management', tabs: {}, scrolls: new Map(),
    projectId: 'safety:project', selection: { kind: 'resources', id: 'machine-a' },
    root: { dataset: {} }, options: { onBeforeNavigate: () => !blocked, onViewMode: () => true },
    fieldOperations: { close() {} }, planImporter: { close() {} }, canChangeFieldContext: () => true,
    draft: dirty ? { values: { name: 'new' }, initial: '{"name":"old"}', files: new Map(), busy: false } : undefined,
    ref(selector) { if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', scrollTop: 21 }); return nodes.get(selector); },
    tab() { return this.tabs[this.module] || 'project'; }, render() { calls.push('render'); }, loadMetrics() { calls.push('metrics'); },
    focusDialog() {}, invalidateAccess() { calls.push('invalidate'); }, refresh() { calls.push('refresh'); },
  });
  return { owner, calls, nodes };
}

test('management rejects removed pages and preserves selected object identity on a valid route', () => {
  const f = studioFixture();
  const originalDocument = globalThis.document;
  globalThis.document = { body: { classList: { remove() {} } } };
  try {
    for (const [module, tab] of [['plan','tasks'], ['field','today'], ['field','coordination'], ['resources','equipment'], ['documents','files'], ['inspection','tasks'], ['__proto__','project']]) {
      assert.equal(f.owner.changeModule(module, tab, true), false);
    }
    assert.deepEqual(f.calls, []);
    assert.equal(f.owner.changeModule('field', 'checks', true), true);
    assert.equal(f.owner.module, 'field');
    assert.equal(f.owner.tabs.field, 'checks');
    assert.deepEqual(f.owner.selection, { kind: 'resources', id: 'machine-a' });
  } finally { globalThis.document = originalDocument; }
});

test('host and unsaved-form guards retain the current page on a blocked route', () => {
  for (const options of [{ blocked: true }, { dirty: true }]) {
    const f = studioFixture(options);
    assert.equal(f.owner.changeModule('field', 'checks', true), false);
    assert.equal(f.owner.module, 'overview');
    assert.deepEqual(f.calls, []);
    if (options.dirty) assert.equal(typeof f.owner.pendingLeave, 'function');
  }
});

test('project selection is guarded and a deferred switch retains its chosen project', () => {
  for (const options of [{ blocked: true }, { dirty: true }]) {
    const f = studioFixture(options);
    const select = { value: 'project-b', dataset: {}, matches: selector => selector.split(',').includes('[data-mg-project]') };
    f.owner.change(select);
    assert.equal(select.value, 'safety:project');
    assert.equal(f.owner.projectId, 'safety:project');
    assert.deepEqual(f.calls, []);
    if (options.dirty) {
      f.owner.draft = undefined;
      f.owner.pendingLeave();
      assert.equal(f.owner.projectId, 'project-b');
      assert.deepEqual(f.calls, ['invalidate', 'refresh']);
    }
  }
});

test('former desktop business shortcuts cannot be invoked directly', () => {
  assert.equal(ManagementStudio.prototype.openBusinessModule, undefined);
  assert.equal(ManagementWorkspace.prototype.openBusinessModule, undefined);
});

test('center exits run the existing permission and draft checks before revealing navigation', () => {
  for (const blocked of [true, false]) {
    const calls = [];
    const owner = Object.assign(Object.create(ManagementWorkspace.prototype), {
      data: { projectId: 'safety:project' }, session: { permissions: ['files', 'models', 'media'] },
      workbench: { onOpenFunctionCenter: id => calls.push(['center', id]) },
      guardNavigation: () => !blocked,
      safety: { spatial: { requestClose: callback => callback() } },
      close() { calls.push(['close']); }, message() {},
    });
    owner.openFunctionCenter('construction');
    assert.deepEqual(calls, blocked ? [] : [['close'], ['center', 'construction']]);
    calls.length = 0;
    owner.session.permissions = ['files'];
    owner.openFunctionCenter('data');
    assert.deepEqual(calls, []);
  }
});

test('engineering draft guard stops management navigation before touching scene editors', () => {
  const owner = Object.assign(Object.create(ManagementWorkspace.prototype), {
    workbench: { canLeaveWorkbench: () => false },
    ui: { canChangeFieldContext() { throw new Error('should not reach scene guard'); } },
  });
  assert.equal(owner.guardNavigation(), false);
});
