import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Cartesian3, EntityCollection } from 'cesium';
import type { RailSafetyFallDemoPatch, RailSafetyFallDemoSnapshot } from './railSafetyFallDemo.ts';
import type { PresentationFallDemoSession } from './railSafetyPanel.ts';

registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: 'export {};' } : next(url, context);
} });
const { RailSafetyPanel } = await import('./railSafetyPanel.ts');
const { ManagementWorkspace } = await import('./managementWorkspace.ts');
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const idle = (): RailSafetyFallDemoSnapshot => ({ active: false, loading: false, direction: 90, angle: 0, maxAngle: 90,
  playing: false, modelCreated: false, sourcePartCount: 0, sourceTriangleCount: 0, entityIds: [], projectionReady: false, projectionBusy: false });

function fixture() {
  const entities = new EntityCollection();
  const addModel = (id: string) => entities.add({ id: 'machinery:' + id, position: Cartesian3.fromDegrees(121, 31), model: { uri: 'test.glb' } });
  const a = addModel('a');
  addModel('b');
  const context = { projectId: 'safety:project', actorId: 'reader', active: true, canView: true, canEdit: false,
    resources: ['a', 'b'].map(id => ({ projectId: 'safety:project', kind: 'equipment', id, status: 'active', deletedAt: '' })) };
  const loads = new Map<string, (success: boolean) => void>();
  const applied: RailSafetyFallDemoPatch[] = [];
  const framed: string[] = [];
  let state = idle(), stops = 0, resets = 0;
  const panel = Object.assign(Object.create(RailSafetyPanel.prototype), {
    context, options: { machineryEntities: entities }, opened: false, destroyed: false,
    checkFallExport() {}, updateFallDemo() {},
    scene: {
      startFallDemo(id: string) {
        state = { ...idle(), resourceId: id, active: true, loading: true };
        panel.fallDemoChanged(state);
        return new Promise<boolean>(resolve => loads.set(id, success => {
          if (state.resourceId === id) {
            state = success ? { ...state, loading: false, modelCreated: true } : { ...idle(), error: '机械资产无法读取' };
            panel.fallDemoChanged(state);
          }
          resolve(success);
        }));
      },
      setFallDemo(patch: RailSafetyFallDemoPatch) {
        applied.push(patch); state = { ...state, ...patch }; panel.fallDemoChanged(state);
      },
      resetFallDemo() { ++resets; state = { ...state, angle: 0, playing: false }; panel.fallDemoChanged(state); },
      frameFallDemo(view: string) { framed.push(view); },
      stopFallDemo() { ++stops; state = idle(); panel.fallDemoChanged(state); },
    },
  });
  const workspace = Object.assign(Object.create(ManagementWorkspace.prototype), {
    session: { permissions: ['models'], userId: 'reader' }, data: { projectId: 'safety:project' },
    active: false, disposed: false, machinery: { isOpen: false, isPicking: false }, railSafety: panel,
  });
  const updates: RailSafetyFallDemoSnapshot[] = [];
  const start = (id = 'a', onChange = (snapshot: RailSafetyFallDemoSnapshot) => { updates.push(snapshot); }): PresentationFallDemoSession | undefined =>
    workspace.startPresentationFallDemo(id, onChange);
  return { start, a, entities, panel, workspace, context, updates, applied, framed, addModel,
    load: (id: string, success = true) => loads.get(id)!(success), stops: () => stops, resets: () => resets };
}

test('a models-only presentation session uses the shared fall controller without opening an editor', async () => {
  const f = fixture(), session = f.start();
  assert.ok(session);
  assert.equal(f.updates.at(-1)?.loading, true);
  session.frame();
  f.load('a'); await tick();
  assert.equal(f.updates.at(-1)?.playing, true);
  assert.deepEqual(f.framed, [], 'opening the demonstration preserves the current camera');
  session.frame(); assert.deepEqual(f.framed, ['oblique']);
  assert.equal(f.updates.at(-1)?.playing, true);
  session.set({ playing: false, direction: 120, angle: 45 });
  assert.equal(f.updates.at(-1)?.angle, 45);
  assert.equal(f.updates.at(-1)?.direction, 120);
  session.reset(); assert.equal(f.resets(), 1);
  assert.equal(f.updates.at(-1)?.angle, 0);
  session.stop(); session.stop();
  assert.equal(f.stops(), 1);
  assert.equal(f.updates.at(-1)?.active, false);
  assert.equal(f.panel.opened, false);
  assert.equal(f.entities.collectionChanged.numberOfListeners, 0);
});

test('closing, changing machine, or losing access during loading cannot autoplay a stale demo', async () => {
  for (const change of ['close', 'switch', 'permission', 'project', 'actor', 'resource', 'entity', 'hidden']) {
    const f = fixture(), session = f.start()!;
    const otherUpdates: RailSafetyFallDemoSnapshot[] = [];
    if (change === 'close') session.stop();
    if (change === 'switch') f.start('b', snapshot => { otherUpdates.push(snapshot); });
    if (change === 'permission') f.workspace.session.permissions = [];
    if (change === 'project') f.workspace.data.projectId = 'other-project';
    if (change === 'actor') f.context.actorId = 'other-reader';
    if (change === 'resource') f.context.resources[0].deletedAt = '2026-12-06';
    if (change === 'entity') { f.entities.remove(f.a); f.addModel('a'); }
    if (change === 'hidden') f.entities.show = false;
    f.load('a'); await tick();
    assert.deepEqual(f.applied, [], change);
    assert.equal(f.updates.at(-1)?.active, false, change);
    session.set({ angle: 50 }); session.reset(); session.frame(); session.stop();
    assert.deepEqual(f.framed, [], change);
    assert.equal(f.resets(), 0, change);
    if (change === 'switch') {
      assert.equal(otherUpdates.at(-1)?.loading, true);
      f.load('b'); await tick();
      assert.deepEqual(f.applied, [{ playing: true }]);
      assert.equal(otherUpdates.at(-1)?.resourceId, 'b');
      assert.equal(f.entities.collectionChanged.numberOfListeners, 1);
    } else assert.equal(f.entities.collectionChanged.numberOfListeners, 0, change);
  }
});

test('temporary pick visibility restores the session and permanent hides stop even a paused demo', async () => {
  const f = fixture(), session = f.start()!;
  f.load('a'); await tick();
  session.set({ playing: false });
  f.entities.show = false; f.entities.show = true;
  await tick(); assert.equal(f.stops(), 0);
  f.a.show = false; await tick();
  assert.equal(f.stops(), 1);
  assert.equal(f.updates.at(-1)?.active, false);
  assert.equal(f.entities.collectionChanged.numberOfListeners, 0);
});

test('unavailable models cannot start and loading failures clear the session with their reason', async () => {
  const f = fixture();
  f.entities.show = false; assert.equal(f.start(), undefined);
  f.entities.show = true; assert.equal(f.start('foreign'), undefined);
  f.workspace.session.permissions = ['files']; assert.equal(f.start(), undefined);
  f.workspace.session.permissions = ['models']; f.panel.opened = true; assert.equal(f.start(), undefined);
  f.panel.opened = false; assert.ok(f.start());
  f.load('a', false); await tick();
  assert.equal(f.updates.at(-1)?.error, '机械资产无法读取');
  assert.equal(f.entities.collectionChanged.numberOfListeners, 0);
  assert.deepEqual(f.applied, []);
});
