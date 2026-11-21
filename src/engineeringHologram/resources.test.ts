import test from 'node:test';
import assert from 'node:assert/strict';
import { controlledHologramUrl, readVerifiedHologramAsset, HologramResourceCache, hologramRequest, HologramRequestError } from './resources.ts';
import { syntheticHologramFixture } from './fixtures.ts';
import { parseEngineeringCatalog } from '../engineeringComponents/catalog.ts';
import type { HologramResource } from '../constructionProgress/types.ts';
const origin = 'http://127.0.0.1:5289';
test('resource boundary refuses remote URLs, credentials, arbitrary local routes and encoded traversal', () => {
  assert.equal(controlledHologramUrl('/__engineering-components/structure-library/bridge/A001/model.glb', origin).origin, origin);
  for (const path of ['https://outside.invalid/model.glb', 'http://user:pass@127.0.0.1:5289/__engineering-components/model.glb', '/__library/model.glb', '/__engineering-components/%2e%2e%2fsecret', '/__engineering-components/model.glb#ignored']) assert.throws(() => controlledHologramUrl(path, origin));
});
test('verified cache rejects corrupt bytes, mismatched members, and aborted requests; bounded cache clears', async () => {
  const source = syntheticHologramFixture(), structureBytes = new TextEncoder().encode(JSON.stringify(source.structure));
  const digest = async (bytes: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  const modelSha256 = await digest(source.bytes), structureSha256 = await digest(structureBytes.buffer), assetFingerprint = 'a'.repeat(64);
  const catalog = parseEngineeringCatalog(source.catalog, { assetFingerprint, structureIndex: { TEST: { path: 'structure-library/bridge/TEST', count: 2, sha256: modelSha256 } } });
  const resource: HologramResource = { resourceId: 'r', projectId: 'p', scopeId: 's', assetFingerprint, unitId: 'TEST', componentIds: ['pile', 'column'], sourceModelRevision: 'synthetic-test',
    modelUrl: '/__engineering-components/model.glb', structureUrl: '/__engineering-components/structure.json', modelSha256, structureSha256, revision: 1, updatedAt: '', updatedBy: 'test' };
  const previousFetch = globalThis.fetch, previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { origin, href: origin + '/' }, configurable: true });
  let count = 0;
  globalThis.fetch = async (input, options) => { count++; options?.signal?.throwIfAborted(); return new Response(String(input).endsWith('structure.json') ? structureBytes : source.bytes); };
  try {
    const cache = new HologramResourceCache(1, 1024 * 1024), signal = new AbortController().signal;
    const first = await cache.load(resource, catalog, signal); assert.equal(first.geometry.components.size, 2); assert.equal(count, 2);
    await cache.load(resource, catalog, signal); assert.equal(count, 2, 'verified bytes reused only within same scope and hashes');
    await assert.rejects(cache.load({ ...resource, componentIds: ['pile'] }, catalog, signal), /成员/);
    await assert.rejects(readVerifiedHologramAsset(resource.modelUrl, 'b'.repeat(64), signal), /校验失败/);
    const aborted = new AbortController(); aborted.abort(); await assert.rejects(cache.load(resource, catalog, aborted.signal), /abort/i);
    assert.ok(cache.retainedBytes > 0); cache.clear(); assert.equal(cache.retainedBytes, 0);
  } finally { globalThis.fetch = previousFetch; if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation); else Reflect.deleteProperty(globalThis, 'location'); }
});

test('successful malformed JSON or incomplete hologram documents fail before callers can replace local state, while valid envelopes retain revisions', async () => {
  const previousFetch = globalThis.fetch, previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { origin, href: origin + '/' }, configurable: true });
  const base = { projectId: 'p', scopeId: 's', assetFingerprint: 'a'.repeat(64), revision: 2, updatedAt: '2026-11-21T00:00:00.000Z', updatedBy: 'test' };
  const resource = { ...base, resourceId: 'r', unitId: 'TEST', componentIds: ['pile'], sourceModelRevision: 'v', modelUrl: '/__engineering-components/model.glb', structureUrl: '/__engineering-components/structure.json', modelSha256: 'b'.repeat(64), structureSha256: 'c'.repeat(64) };
  const config = { ...base, resourceId: 'r', value: { mode: 'overlay', opacity: 0.5, wireframe: true, direction: [0, 0, 1], distance: 5, level: 'whole', visible: true } };
  const annotation = { ...base, annotationId: 'n', componentId: 'pile', measurementKey: 'verticalSpan', value: { displayValue: null, unit: 'm', anchor: [0, 0, 0], offset: [0, 0, 1], leader: true, visible: true } };
  const cases = [['/hologram/resources', { resource }], ['/hologram/config', { config }], ['/dimensions/annotations', { annotation }]] as const;
  const body = { projectId: 'p', scopeId: 's', assetFingerprint: base.assetFingerprint, idempotencyKey: 'same-key', expectedRevision: 1 }, before = JSON.stringify(body), signal = new AbortController().signal;
  try {
    for (const [path, expected] of cases) {
      for (const response of ['{"operationId":', '{}', 'null', JSON.stringify({ ...expected, [Object.keys(expected)[0]]: { ...Object.values(expected)[0], value: {} } })]) {
        // Resource has no value field, so its malformed-member case is handled below.
        if (path === '/hologram/resources' && response.includes('"value"')) continue;
        globalThis.fetch = async () => new Response(response, { status: 200 });
        await assert.rejects(hologramRequest(path, 'p', signal, body), error => error instanceof HologramRequestError && error.status === 200);
      }
      globalThis.fetch = async () => new Response(JSON.stringify(expected), { status: 200 });
      assert.deepEqual(await hologramRequest(path, 'p', signal, body), expected); assert.equal(JSON.stringify(body), before);
    }
    for (const [path, response] of [['/hologram/resources?scopeId=s', { resources: [{}], availableUnits: [] }], ['/hologram/config?scopeId=s', { config: {} }], ['/dimensions/annotations?scopeId=s', { annotations: [{}] }]] as const) {
      globalThis.fetch = async () => new Response(JSON.stringify(response), { status: 200 }); await assert.rejects(hologramRequest(path, 'p', signal), HologramRequestError);
    }
    globalThis.fetch = async () => new Response(JSON.stringify({ resource: { ...resource, componentIds: null } }), { status: 200 });
    await assert.rejects(hologramRequest('/hologram/resources', 'p', signal, body), HologramRequestError);
    globalThis.fetch = async () => new Response('{"config":null}', { status: 200 }); assert.deepEqual(await hologramRequest('/hologram/config?scopeId=s', 'p', signal), { config: null });
    globalThis.fetch = async () => new Response('{"error":"conflict"}', { status: 409 }); await assert.rejects(hologramRequest('/hologram/config', 'p', signal, body), error => error instanceof HologramRequestError && error.status === 409);
  } finally { globalThis.fetch = previousFetch; if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation); else Reflect.deleteProperty(globalThis, 'location'); }
});
