import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { Matrix4, PrimitiveCollection, type Viewer } from 'cesium';
import { buildPipelinePlan } from './definition.ts';
import { PipelineScene } from './scene.ts';
import type { PipelineContext, PipelinePlan } from './types.ts';

let directory: string, Controller: { prototype: object };
before(async () => {
  directory = await mkdtemp(join(process.cwd(), '.pipeline-controller-lifecycle-'));
  const output = join(directory, 'controller.mjs');
  await build({ entryPoints: ['src/undergroundPipelines/controller.ts'], outfile: output, bundle: true,
    platform: 'node', format: 'esm', packages: 'external', loader: { '.css': 'empty' } });
  Controller = (await import(pathToFileURL(output).href)).UndergroundPipelinesController;
});
after(async () => {
  if (directory) { assert.equal(dirname(resolve(directory)), process.cwd()); await rm(directory, { recursive: true, force: true }); }
});
function plan(): PipelinePlan {
  return buildPipelinePlan({ name: 'Synthetic pipe', diameterMm: 300, coverDepth: 1, color: '#35d7ff',
    source: { fileName: 'synthetic.dxf', sha256: 'b'.repeat(64), parserVersion: 1,
      feature: { id: 'line', layer: 'PIPE', sourceType: 'LINE', closed: false, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] } },
    coordinates: { mode: 'local', referenceX: 0, referenceY: 0, longitude: 120, latitude: 30, rotation: 0, unit: 'm', axisOrder: 'eastNorth' },
    reference: { modelId: 'photo', modelName: 'Synthetic photo', longitude: 120, latitude: 30, height: 20,
      transform: Matrix4.toArray(Matrix4.IDENTITY), pickedAt: '2026-12-02T00:00:00.000Z' },
  }, { id: 'synthetic-pipe', projectId: 'safety:project', revision: 1 });
}
function fixture() {
  let current: PipelineContext | null = { projectId: 'safety:project', actorId: 'synthetic-actor', canEdit: true };
  const states: Array<{ plans: PipelinePlan[]; canEdit: boolean; status: string }> = [], primitives = new PrimitiveCollection();
  const viewer = { scene: { primitives, requestRender() {} } } as unknown as Viewer;
  const owner = Object.assign(Object.create(Controller.prototype), {
    context: { ...current }, contextEpoch: 0, epoch: 0, disposed: false, plans: [], visible: {}, renderErrors: new Map(), renderedPlans: new Set(),
    draft: { name: 'Synthetic pipe', diameterMm: 300, coverDepth: 1, color: '#35d7ff' }, dirty: false, busy: false, committing: false,
    active: false, status: '', error: false, xray: false, scene: new PipelineScene(viewer),
    panel: { render(value: { plans: PipelinePlan[]; canEdit: boolean; status: string }) { states.push(structuredClone(value)); }, setDrawing() {} },
    options: { getContext: () => current, getPhotographies: () => [], getModels: () => [], onChanged() {}, toast() {} },
    store: { list: async () => ({ version: 1, projectId: 'safety:project', plans: [] }) },
    referenceCurrent: () => true,
  });
  return { owner, states, primitives, setCurrent(value: PipelineContext | null) { current = value; },
    dispose() { owner.scene.destroy(); primitives.destroy(); } };
}

test('pending load discards a response when read permission changed before context synchronization', async () => {
  const f = fixture(), saved = plan();
  try {
    f.owner.store.list = async () => { f.setCurrent(null); return { version: 1, projectId: 'safety:project', plans: [saved] }; };
    await f.owner.loadPlans(f.owner.context);
    assert.deepEqual(f.owner.plans, []); assert.equal(f.primitives.length, 0);
    assert.ok(f.states.every(state => state.plans.length === 0));
  } finally { f.dispose(); }
});

test('revocation during geometry preparation cannot publish a node or leave an editable old-project list', async () => {
  const f = fixture(), saved = plan();
  try {
    f.owner.store.list = async () => ({ version: 1, projectId: 'safety:project', plans: [saved] });
    f.owner.scene.canFit = () => { f.setCurrent(null); return true; };
    await f.owner.loadPlans(f.owner.context);
    assert.equal(f.primitives.length, 0); assert.deepEqual(f.owner.plans, []);
    assert.equal(f.states.at(-1)!.canEdit, false);
  } finally { f.dispose(); }
});

test('edit entry refuses stale actor, revoked resource permission and pending project loads', () => {
  const f = fixture(), saved = plan();
  try {
    f.owner.plans = [saved];
    f.setCurrent({ ...f.owner.context, actorId: 'different-actor' }); assert.equal(f.owner.editPlan(saved.id), false);
    f.setCurrent({ ...f.owner.context, canEdit: false }); assert.equal(f.owner.editPlan(saved.id), false);
    f.setCurrent({ ...f.owner.context }); f.owner.load = new AbortController(); assert.equal(f.owner.editPlan(saved.id), false);
    assert.equal(f.owner.editing, undefined); assert.equal(f.owner.dirty, false); assert.equal(f.primitives.length, 0);
  } finally { f.dispose(); }
});

test('late failure from a replaced task cannot overwrite the current status or busy state', () => {
  const f = fixture();
  try {
    const old = f.owner.startTask('old task'), current = f.owner.startTask('current task');
    f.owner.taskError(new Error('late failure'), old); f.owner.finishTask(old);
    assert.equal(f.owner.status, 'current task'); assert.equal(f.owner.busy, true); assert.equal(f.owner.task, current.controller);
    assert.throws(() => f.owner.assertTask(old), { name: 'AbortError' });
  } finally { f.dispose(); }
});

test('lost save response is confirmed by matching persisted content and revision before publishing', async () => {
  const f = fixture(), saved = plan();
  try {
    f.owner.preview = saved; f.owner.dirty = true; f.owner.collision = { status: 'complete', verdict: 'clear', checkedTargets: 1, unresolved: [], hits: [] };
    let readBack = 0;
    f.owner.store = { upsert: async () => { throw new TypeError('synthetic lost response'); },
      list: async () => { readBack++; return { version: 1, projectId: saved.projectId, plans: [saved] }; } };
    await f.owner.save();
    assert.equal(readBack, 1); assert.deepEqual(f.owner.plans, [saved]); assert.equal(f.owner.dirty, false);
    assert.equal(f.owner.preview, undefined); assert.equal(f.primitives.length, 1); assert.equal(f.owner.committing, false);
  } finally { f.dispose(); }
});

test('a different stored revision cannot confirm a lost response or discard the current draft', async () => {
  const f = fixture(), saved = plan();
  try {
    f.owner.preview = saved; f.owner.dirty = true; f.owner.collision = { status: 'complete', verdict: 'clear', checkedTargets: 1, unresolved: [], hits: [] };
    f.owner.store = { upsert: async () => { throw new Error('revision conflict'); },
      list: async () => ({ version: 1, projectId: saved.projectId, plans: [{ ...saved, revision: 2 }] }) };
    await f.owner.save();
    assert.equal(f.owner.dirty, true); assert.equal(f.owner.preview, saved); assert.deepEqual(f.owner.plans, []);
    assert.equal(f.primitives.length, 0); assert.match(f.owner.status, /保存未确认/);
  } finally { f.dispose(); }
});

test('lost delete response is only confirmed when readback no longer contains the record', async () => {
  const f = fixture(), saved = plan();
  try {
    f.owner.plans = [saved];
    f.owner.store = { remove: async () => { throw new TypeError('synthetic lost response'); },
      list: async () => ({ version: 1, projectId: saved.projectId, plans: [] }) };
    assert.equal(await f.owner.removePlan(saved.id, true), true); assert.deepEqual(f.owner.plans, []);
    assert.equal(f.owner.busy, false); assert.equal(f.owner.committing, false);
  } finally { f.dispose(); }
});
