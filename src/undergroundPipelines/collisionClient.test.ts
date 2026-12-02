import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker as NodeWorker } from 'node:worker_threads';
import { PipelineCollisionClient } from './collisionClient.ts';
import { acquireContactWorkLease } from '../modelContactOcclusion/workQueue.ts';
import type { PipelineCollisionInput, PipelineCollisionResult } from './collisionTypes.ts';

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage?: (event: { data: any }) => void;
  onerror?: (event: { message: string; preventDefault(): void }) => void;
  onmessageerror?: () => void;
  terminated = false; messages: any[] = [];
  constructor() { FakeWorker.instances.push(this); }
  postMessage(message: any, transfer: Transferable[] = []) { this.messages.push(structuredClone(message, { transfer })); }
  terminate() { this.terminated = true; }
  send(data: any) { this.onmessage?.({ data }); }
}
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const input = (): PipelineCollisionInput => ({ worldToLocal: [...identity], segments: [{ id: 's', a: [-1, 0, 0], b: [1, 0, 0], radius: .1 }],
  sources: [{ id: 'm', name: '模型', boxes: [{ id: 'range', bounds: [0, -1, -1, 0, 1, 1], boxToWorld: [...identity] }] }] });
const result: PipelineCollisionResult = { status: 'complete', verdict: 'clear', checkedTargets: 1, totalTargets: 1, unresolved: [], hits: [],
  stats: { sourceBoxes: 1, testedBoxes: 1, inputBytes: 176, estimatedBytes: 4096, checks: 1, milliseconds: 1 } };
function setup(t: test.TestContext) {
  FakeWorker.instances = []; const previous = globalThis.Worker; globalThis.Worker = FakeWorker as unknown as typeof Worker;
  const client = new PipelineCollisionClient(); t.after(() => { client.dispose(); globalThis.Worker = previous; }); return client;
}
const ready = async () => { await Promise.resolve(); await Promise.resolve(); };
const finish = (worker: FakeWorker, value = result) => worker.send({ kind: 'result', id: worker.messages[0].id, result: value });

test('owned snapshots preserve source metadata and release successful Workers', async t => {
  const client = setup(t), source = input(), phases: string[] = [];
  const pending = client.run(source, { onProgress: p => phases.push(p.phase) }); await ready();
  const worker = FakeWorker.instances[0], request = worker.messages[0];
  (source.sources[0].boxes[0].bounds as number[])[0] = 42; source.segments[0].a[0] = 99;
  assert.equal(request.input.sources[0].boxes[0].bounds[0], 0); assert.equal(request.input.segments[0].a[0], -1);
  assert.equal(source.sources[0].boxes[0].bounds.length, 6);
  worker.send({ kind: 'progress', id: request.id, progress: { phase: 'query' } }); finish(worker);
  assert.equal(await pending, result); assert.equal(worker.terminated, true); assert.deepEqual(phases, ['queued', 'query']);
});
test('external cancellation, replacement and disposal terminate Workers and reject stale publication', async t => {
  const client = setup(t), controller = new AbortController();
  const first = client.run(input(), { signal: controller.signal }), rejected = assert.rejects(first, { name: 'AbortError' }); await ready();
  const old = FakeWorker.instances[0]; controller.abort(); await rejected; assert.equal(old.terminated, true);
  const second = client.run(input()), rejectSecond = assert.rejects(second, { name: 'AbortError' }); await ready();
  const superseded = FakeWorker.instances[1]; const third = client.run(input()); await rejectSecond; await ready();
  const current = FakeWorker.instances[2]; finish(old); finish(superseded); current.send({ kind: 'result', id: 0, result: 'stale' }); finish(current);
  assert.equal(await third, result); assert.equal(superseded.terminated, true);
  const last = client.run(input()), rejectLast = assert.rejects(last, { name: 'AbortError' }); await ready(); client.dispose(); await rejectLast;
  await assert.rejects(client.run(input()), /已释放/);
});
test('a result already queued in a microtask is still rejected when its run is superseded', async t => {
  const client = setup(t), first = client.run(input()), rejected = assert.rejects(first, { name: 'AbortError' }); await ready();
  finish(FakeWorker.instances[0]); const second = client.run(input()); await rejected; await ready(); finish(FakeWorker.instances[1]);
  assert.equal(await second, result);
});
test('range work does not acquire or block the existing contact geometry queue', async t => {
  const client = setup(t), release = await acquireContactWorkLease();
  try {
    const pending = client.run(input()); await ready(); assert.equal(FakeWorker.instances.length, 1);
    finish(FakeWorker.instances[0]); assert.equal(await pending, result);
  } finally { release(); }
});
test('budgets are checked before copying and again after a caller progress callback', async t => {
  const client = setup(t); const bad = input(); bad.limits = { maxInputBytes: 1 };
  assert.equal((await client.run(bad)).verdict, 'unknown'); assert.equal(FakeWorker.instances.length, 0);
  const mutable = input(), pending = client.run(mutable, { onProgress: () => { mutable.limits = { maxBoxes: 1 }; mutable.sources[0].boxes.push({ ...mutable.sources[0].boxes[0] }); } });
  const r = await pending; assert.equal(r.status, 'failed'); assert.equal(r.verdict, 'unknown'); assert.equal(FakeWorker.instances.length, 0);
});
test('timeout, Worker unavailable/crash/decoding and progress errors remain unknown and release Workers', async t => {
  const client = setup(t); const slow = input(); slow.limits = { timeoutMs: 5 };
  const timed = await client.run(slow); assert.equal(timed.verdict, 'unknown'); assert.equal(FakeWorker.instances[0].terminated, true);
  globalThis.Worker = undefined as unknown as typeof Worker; const unsupported = await client.run(input()); assert.equal(unsupported.status, 'failed');
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  let pending = client.run(input()); await ready(); let worker = FakeWorker.instances.at(-1)!;
  worker.onerror?.({ message: 'GPU-independent worker crash', preventDefault() {} }); assert.equal((await pending).verdict, 'unknown'); assert.equal(worker.terminated, true);
  pending = client.run(input()); await ready(); worker = FakeWorker.instances.at(-1)!; worker.onmessageerror?.(); assert.equal((await pending).status, 'failed');
  pending = client.run(input(), { onProgress: p => { if (p.phase === 'query') throw new Error('callback'); } }); await ready(); worker = FakeWorker.instances.at(-1)!;
  worker.send({ kind: 'progress', id: worker.messages[0].id, progress: { phase: 'query' } }); assert.equal((await pending).status, 'failed');
  const abort = new AbortController(); abort.abort(); await assert.rejects(client.run(input(), { signal: abort.signal }), { name: 'AbortError' });
  pending = client.run(input()); await ready(); finish(FakeWorker.instances.at(-1)!); assert.equal(await pending, result);
});
test('actual module Worker computes model ranges and returns only a local suspected witness', async t => {
  const client = setup(t);
  class RealWorker {
    onmessage?: (event: { data: unknown }) => void; onerror?: (event: { message: string; preventDefault(): void }) => void; onmessageerror?: () => void;
    worker: NodeWorker;
    constructor(url: URL) {
      const script = `import {parentPort} from 'node:worker_threads';globalThis.self={postMessage:value=>parentPort.postMessage(value)};await import(${JSON.stringify(url.href)});parentPort.on('message',data=>self.onmessage({data}));`;
      this.worker = new NodeWorker(new URL(`data:text/javascript,${encodeURIComponent(script)}`));
      this.worker.on('message', data => this.onmessage?.({ data })); this.worker.on('error', error => this.onerror?.({ message: error.message, preventDefault() {} }));
      this.worker.on('messageerror', () => this.onmessageerror?.());
    }
    postMessage(value: unknown, transfer: ArrayBuffer[]) { this.worker.postMessage(value, transfer); }
    terminate() { void this.worker.terminate(); }
  }
  globalThis.Worker = RealWorker as unknown as typeof Worker;
  const source = input(), r = await client.run(source);
  assert.equal(r.verdict, 'collision'); assert.equal(r.status, 'complete'); assert.equal(r.hits[0].sourceId, 'm'); assert.equal(r.hits[0].relation, 'range-overlap');
  assert.deepEqual(r.hits[0].pointOnObstacle, [0, 0, 0]); assert.deepEqual(source.sources[0].boxes[0].bounds, [0, -1, -1, 0, 1, 1]);
});
