import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { PresentationScreenRecorder } from './presentationScreenRecorder';

class Control extends EventTarget {
  dataset: Record<string, string> = {};
  hidden = true;
  href?: string;
  private controls = new Map<string, Control>();
  querySelector(selector: string): Control {
    if (!this.controls.has(selector)) this.controls.set(selector, new Control());
    return this.controls.get(selector)!;
  }
  setAttribute() {}
  removeAttribute(name: string) { if (name === 'href') delete this.href; }
  focus() {}
  click() { this.dispatchEvent(new Event('click')); }
}

function fixture(t: TestContext) {
  let resolveShare!: (stream: unknown) => void;
  const share = new Promise(resolve => { resolveShare = resolve; });
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop() { this.readyState = 'ended'; } });
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const encoders: Encoder[] = [];
  class Encoder {
    static isTypeSupported(type: string) { return type === 'video/mp4'; }
    mimeType = 'video/mp4';
    state = 'inactive';
    ondataavailable?: (event: {data: Blob}) => void;
    onstop?: () => void;
    stops = 0;
    constructor() { encoders.push(this); }
    start() { this.state = 'recording'; }
    data(text: string) { this.ondataavailable?.({data: new Blob([text])}); }
    stop() {
      this.state = 'inactive'; this.stops++;
      queueMicrotask(() => { this.data('final'); this.onstop?.(); });
    }
  }
  const browser = Object.assign(new EventTarget(), {setTimeout, clearTimeout});
  const globals = {window: browser, navigator: {mediaDevices: {getDisplayMedia: () => share}}, MediaRecorder: Encoder};
  let recorder: PresentationScreenRecorder;
  t.after(() => recorder?.dispose());
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {configurable: true, value});
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  }
  const host = new Control();
  recorder = new PresentationScreenRecorder(host as unknown as HTMLElement);
  recorder.setActive(true);
  return { host, toggle: host.querySelector('[data-sp-record]'), recorder, track, encoders, grant: () => resolveShare(stream) };
}

test('a pending share and the resulting encoder survive workbench transitions through the final chunk', async t => {
  const { host, toggle, recorder, track, encoders, grant } = fixture(t);
  toggle.click();
  assert.equal(host.dataset.phase, 'choosing');
  recorder.setActive(false);
  grant(); await setImmediate();
  assert.equal(host.dataset.phase, 'recording');
  const [encoder] = encoders;
  const workbenchChunks = Array.from({length: 125}, (_, frame) => `workbench-${frame}/`);
  for (const chunk of workbenchChunks) encoder.data(chunk);
  recorder.setActive(true);
  encoder.data('presentation/');
  recorder.setActive(false);
  assert.equal(track.readyState, 'live');
  assert.equal(encoders.length, 1);
  assert.equal(encoder.stops, 0);
  toggle.click();
  await setImmediate();
  assert.equal(encoder.stops, 1);
  assert.equal(track.readyState, 'ended');
  assert.equal(host.dataset.phase, 'idle');
  const url = host.querySelector('a').href;
  assert.ok(url);
  assert.equal(await (await fetch(url)).text(), workbenchChunks.join('') + 'presentation/final');
});

test('leaving the platform while permission is pending releases a late grant without starting an encoder', async t => {
  const { host, toggle, recorder, track, encoders, grant } = fixture(t);
  toggle.click();
  recorder.dispose();
  grant(); await setImmediate();
  assert.equal(track.readyState, 'ended');
  assert.equal(encoders.length, 0);
  assert.equal(host.dataset.phase, 'idle');
  assert.equal(host.querySelector('a').href, undefined);
});

test('an access change keeps the shared track live and prevents old encoder callbacks from publishing prior-context frames', async t => {
  const { host, toggle, recorder, track, encoders, grant } = fixture(t);
  toggle.click();
  recorder.contextChanged();
  grant(); await setImmediate();
  const [prior] = encoders;
  prior.data('previous-context/');
  const lateData = prior.ondataavailable!;
  const lateStop = prior.onstop!;
  recorder.contextChanged();
  await setImmediate();
  assert.equal(track.readyState, 'live');
  assert.equal(host.dataset.phase, 'recording');
  assert.equal(encoders.length, 2);
  lateData({data: new Blob(['late-previous-context/'])}); lateStop();
  assert.equal(host.dataset.phase, 'recording');
  encoders[1].data('current-context/');
  toggle.click(); await setImmediate();
  const url = host.querySelector('a').href;
  assert.ok(url);
  assert.equal(await (await fetch(url)).text(), 'current-context/final');
});

test('changing access during manual finalization cannot publish the previous scope to the new view', async t => {
  const { host, toggle, recorder, track, encoders, grant } = fixture(t);
  toggle.click();
  grant(); await setImmediate();
  encoders[0].data('previous-context/');
  const lateStop = encoders[0].onstop!;
  toggle.click();
  assert.equal(host.dataset.phase, 'finishing');
  recorder.contextChanged();
  lateStop(); await setImmediate();
  assert.equal(track.readyState, 'ended');
  assert.equal(host.dataset.phase, 'idle');
  assert.equal(host.querySelector('a').href, undefined);
});

test('the first resolved project snapshot retains frames captured during startup, and a later invalidation revokes the clip', async t => {
  const hooks = registerHooks({ load(url, context, next) {
    return url.endsWith('/scenePresentation.css') ? {format: 'module', shortCircuit: true, source: 'export {};'} : next(url, context);
  } });
  t.after(() => hooks.deregister());
  const { ScenePresentation } = await import('./scenePresentation.ts');
  const { host, toggle, recorder, grant, encoders } = fixture(t);
  const snapshot = {projectName: 'Startup demo', items: [], overrides: {}, ready: false};
  // Use the production snapshot handler without mounting its unrelated canvas and scene controls.
  const owner = Object.assign(Object.create(ScenePresentation.prototype), {
    snapshot, recording: recorder, fallDemo: {close() {}},
  }) as InstanceType<typeof ScenePresentation>;
  const publish = (contextKey: string, recordingContextPending: boolean) =>
    owner.setSnapshot({...snapshot, contextKey, recordingContextPending});
  toggle.click(); grant(); await setImmediate();
  encoders[0].data('startup/');
  publish('before-management', true);
  publish('waiting-for-project', true);
  recorder.setActive(false);
  publish('project-A/reader', false);
  publish('project-A/reader', false);
  assert.equal(encoders.length, 1);
  encoders[0].data('workbench/');
  toggle.click(); await setImmediate();
  const clip = host.querySelector('a').href;
  assert.ok(clip);
  assert.equal(await (await fetch(clip)).text(), 'startup/workbench/final');
  publish('access-invalidated', true);
  assert.equal(host.querySelector('a').href, undefined);
  await assert.rejects(fetch(clip));
});
