import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { SceneLibrary } from '../src/sceneLibrary.ts';
import { createProjectLibrary } from '../server/projectLibrary.ts';

const originals = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, XMLHttpRequest: globalThis.XMLHttpRequest };
const scenes = [];
afterEach(() => {
  for (const scene of scenes.splice(0)) { clearTimeout(scene.updateTimer); clearTimeout(scene.cameraTimer); }
  for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) Reflect.deleteProperty(globalThis, key);
    else globalThis[key] = value;
  }
});
function fixture() {
  const events = {}, state = { actor: 'A', context: 'project/A', generation: '1', editable: true };
  globalThis.window = { setTimeout, clearTimeout, addEventListener(name, callback) { events[name] = callback; } };
  globalThis.document = { querySelector: () => null };
  const camera = { moveStart: { addEventListener() {} }, moveEnd: { addEventListener() {} },
    positionWC: { x: 1, y: 2, z: 3 }, directionWC: { x: 1, y: 0, z: 0 }, upWC: { x: 0, y: 0, z: 1 } };
  const scene = new SceneLibrary({
    viewer: { camera }, getImports: () => [], getBasemap: () => 'street', getActorId: () => state.actor,
    getContextKey: () => state.context, getPhotogrammetryContextKey: () => state.generation,
    canEditRecord: () => state.editable, layersChanged() {}, restoreVideo: async (files, settings) => {
      state.restored = { pos: await files.pos.text(), settings };
    }
  });
  scene.starting = false; scene.render = () => {}; scenes.push(scene);
  scene.records.set('model', { id: 'model', kind: 'Model', settings: { scale: 1 } });
  return { scene, events, state, camera };
}

test('a rejected edit never retries at pagehide, but a network failure retries only in the same context', async () => {
  for (const status of [401, 403, 409, 412, 503, 'offline']) {
    for (const change of ['none', 'actor', 'project', 'grant', 'revoke']) {
      const { scene, events, state } = fixture();
      let attempts = 0;
      globalThis.fetch = async (_, request) => {
        attempts++; assert.equal(request.headers['X-Cesium-Expected-Actor'], 'A');
        assert.deepEqual(JSON.parse(request.body), { settings: { scale: 2 } });
        if (status === 'offline') throw new TypeError('offline');
        return Response.json({ error: 'rejected' }, { status });
      };
      scene.queueUpdate('model', { settings: { scale: 2 } });
      await scene.flush(); assert.equal(attempts, 1);
      if (change === 'actor') state.actor = 'B';
      if (change === 'project') state.context = 'project2/A';
      if (change === 'grant') state.generation = '2';
      if (change === 'revoke') state.editable = false;
      events.pagehide(); await scene.flushTail;
      const retry = change === 'none' && (status === 503 || status === 'offline');
      assert.equal(attempts, retry ? 2 : 1, String(status) + '/' + change);
      clearTimeout(scene.updateTimer);
    }
  }
});

test('a changed account neither inherits pending edits nor receives a late result', async () => {
  const { scene, state } = fixture();
  const { promise, resolve } = Promise.withResolvers(), started = Promise.withResolvers();
  const writes = [];
  globalThis.fetch = async (_, request) => {
    writes.push(JSON.parse(request.body)); started.resolve(); await promise;
    return Response.json({ id: 'model', kind: 'Model', settings: { scale: 3 } });
  };
  state.editable = false;
  scene.queueUpdate('model', { settings: { scale: 2 } }); await scene.flush();
  assert.equal(writes.length, 0);
  state.editable = true;
  scene.queueUpdate('model', { settings: { scale: 3 } });
  const saving = scene.flush(); await started.promise;
  state.actor = 'B'; resolve(); await saving;
  assert.equal(scene.records.get('model').settings.scale, 1);
  scene.queueUpdate('model', { settings: { scale: 4 } });
  state.actor = 'C';
  scene.queueUpdate('model', { visible: false }); await scene.flush();
  assert.deepEqual(writes, [{ settings: { scale: 3 } }, { visible: false, settings: {} }]);
});

test('file upload, copy and PUT pin one session; only an explicit retry in the original account and project may resume', async () => {
  for (const stop of ['source', 'copy', 'PUT']) {
    const { scene, state, events } = fixture(), calls = [];
    state.project = 'p1'; scene.hooks.getProjectId = () => state.project;
    state.actor = '用户A';
    const files = { source: { name: 'asset.skp', blob: new Blob(['source']) } };
    const save = () => scene.save('asset', 'fixture', 'Model', {}, files, { type: 'model', url: '/converted' });
    let committed, interrupted = false;
    globalThis.fetch = async (url, request) => {
      assert.equal(request.headers['X-Cesium-Expected-Actor'], encodeURIComponent('用户A'));
      const stage = request.method === 'POST' ? (url.includes('/copy') ? 'copy' : 'source') : request.method || 'GET';
      calls.push(stage);
      if (!interrupted && stage === stop) {
        state.actor = 'B'; state.generation = '2'; interrupted = true;
      }
      if (stage === 'GET') return committed ? Response.json(committed) : Response.json({}, { status: 404 });
      if (stage === 'PUT') { committed = JSON.parse(request.body); return Response.json(committed); }
      return Response.json({ name: stage, url: '/file/' + stage });
    };
    await assert.rejects(save(), /账号/);
    const expected = ['source', 'copy', 'PUT'].slice(0, ['source', 'copy', 'PUT'].indexOf(stop) + 1);
    assert.deepEqual(calls, expected);
    assert.equal(scene.records.has('asset'), false);
    assert.equal(scene.canUseDraft(scene.drafts.get('asset')), false);
    await assert.rejects(save(), /原账号/);
    await assert.rejects(scene.delete('asset', false, { throwOnFailure:true }), /原账号/);
    state.actor = '用户A'; state.project = 'p2'; await assert.rejects(save(), /原工程/);
    state.project = 'p1'; state.editable = false; await assert.rejects(save(), /编辑权限/);
    state.editable = true; state.generation = '3';
    events.pagehide(); await scene.flushTail;
    assert.deepEqual(calls, expected, 'no automatic draft retry after login');
    const record = await save();
    assert.equal(record.id, 'asset'); assert.equal(scene.drafts.size, 0);
    assert.deepEqual(calls.slice(expected.length), stop === 'PUT' ? ['GET'] : ['GET', 'source', 'copy', 'PUT']);
    assert.ok(!JSON.stringify(committed).includes('用户A'));
  }
});

test('a video XHR is bound to its actor and stops before the next file or PUT on access changes', async () => {
  for (const stop of ['progress', 'load', 'none']) {
    const { scene, state } = fixture(), sent = [];
    const media = name => ({ name, blob: new Blob(['abc']) });
    globalThis.XMLHttpRequest = class {
      upload = {}; headers = {};
      open(method, url) { this.url = url; }
      setRequestHeader(name, value) { this.headers[name] = value; }
      abort() { this.aborted = true; this.onabort(); }
      send() {
        assert.equal(this.headers['X-Cesium-Expected-Actor'], 'A');
        sent.push(this.url.includes('/video?') ? 'video' : 'pos');
        if (stop === 'progress') state.editable = false;
        this.upload.onprogress({ loaded: 1 });
        if (this.aborted) return;
        if (stop === 'load') state.actor = 'B';
        this.response = { url: '/file' }; this.status = 200; this.onload();
      }
    };
    globalThis.fetch = async (_, request) => {
      assert.equal(request.headers['X-Cesium-Expected-Actor'], 'A');
      sent.push(request.method); return Response.json(JSON.parse(request.body));
    };
    const task = scene.save('video', 'clip', 'Drone Video', {}, { video: media('clip.mp4'), pos: media('pos.csv') });
    if (stop === 'none') {
      await task; assert.deepEqual(sent, ['video','pos','PUT']);
    } else {
      await assert.rejects(task, /账号|权限/); assert.deepEqual(sent, ['video']);
      assert.equal(scene.records.has('video'), false); assert.equal(scene.drafts.has('video'), true);
    }
    assert.equal(scene.pending, 0); assert.equal(scene.saveProgress.size, 0);
  }
});

test('pagehide immediately submits the last workbench pose once; presentation and later accounts cannot replace it', async () => {
  const { scene, camera, events, state } = fixture(), sent = [];
  globalThis.fetch = async (url, request) => {
    sent.push({ url, pose: JSON.parse(request.body), order: request.headers['X-Cesium-View-Order'], keepalive: request.keepalive });
    return Response.json({ ok: true });
  };
  scene.viewReady = true;
  scene.saveView(); camera.positionWC.x = 12; scene.saveView();
  scene.presentationCamera = {}; camera.positionWC.x = 99; scene.saveView();
  events.pagehide(); events.pagehide();
  assert.equal(sent.length, 1); assert.equal(sent[0].pose.position[0], 12);
  assert.equal(sent[0].url, '/__library/view'); assert.equal(sent[0].keepalive, true);
  assert.match(sent[0].order, /\.1$/); assert.equal(scene.cameraTimer, 0);
  scene.presentationCamera = undefined; scene.saveView();
  state.context = 'project/B'; events.pagehide(); assert.equal(sent.length, 1);
  await scene.flushTail;
});

test('two editors, catalogue refresh, a lost POS reply, a stale PATCH and a reopen preserve one coherent version', async () => {
  const parent = join(process.cwd(), 'tmp/library-save-consistency');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'case-'));
  const db = createProjectLibrary(directory);
  const server = createServer((req, res) => void db.middleware(req, res, () => res.end()));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const writes = [];
  let lose = true;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method) writes.push([init.method, init.headers['If-Match']]);
    const response = await originals.fetch(new URL(url, origin), init);
    if (lose && init.method === 'POST') {
      lose = false; assert.equal(response.status, 200); await response.text(); throw new TypeError('lost reply');
    }
    return response;
  };
  try {
    const a = fixture(), b = fixture();
    const base = { version: 1, mode: 'cc-overlay', selectedIds: [] };
    const initial = await db.save('cc', { id: 'cc', version: 1, visible: true, kind: 'Drone Video', name: 'CC', files: {}, settings: { video: base } });
    a.scene.records.set('cc', initial);
    const first = new File(['aaa'], 'a.csv', { lastModified: 1 }), next = new File(['bbb'], 'b.csv', { lastModified: 2 });
    const video = file => ({ ...base, fileMetadata: { pos: { name: file.name, size: file.size, lastModified: file.lastModified } } });
    await a.scene.updateVideoOverlaySettings('cc', video(first), first);
    assert.deepEqual(writes, [['POST', '"1"']]);
    await b.scene.openVideoOverlayScheme('cc');
    await a.scene.updateVideoOverlaySettings('cc', video(next), next);
    assert.deepEqual(writes, [['POST', '"1"'], ['POST', '"2"']]);
    const index = join(db.root, 'records', 'cc', 'record.json'), before = await readFile(index);
    await b.scene.refreshVideoOverlaySchemes();
    assert.equal(b.scene.records.get('cc').revision, 3);
    await assert.rejects(b.scene.updateVideoOverlaySettings('cc', video(first), first), { status: 412 });
    assert.deepEqual(writes.at(-1), ['PATCH', '"2"']);
    await assert.rejects(b.scene.updateVideoOverlaySettings('cc', video(next), next), { status: 412 });
    assert.deepEqual(writes.at(-1), ['POST', '"2"']);
    await assert.rejects(db.patch('cc', { settings: { video: video(first) } }), { status: 409 });
    assert.equal((await readdir(join(db.root, 'records', 'cc', 'pos'))).length, 2);
    assert.deepEqual(await readFile(index), before);
    await b.scene.openVideoOverlayScheme('cc');
    assert.deepEqual(b.state.restored, { pos: 'bbb', settings: video(next) });
    await b.scene.updateVideoOverlaySettings('cc', { ...video(next), opacity: 0.5 }, next);
    assert.deepEqual(writes.at(-1), ['PATCH', '"3"']);
    const [saved] = (await createProjectLibrary(directory).list()).records;
    assert.equal(saved.revision, 4); assert.equal(saved.files.pos.name, 'b.csv');
    assert.equal(saved.settings.video.opacity, 0.5);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
