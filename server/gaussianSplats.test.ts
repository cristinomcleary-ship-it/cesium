import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { setManagementActor } from './management/actorContext.ts';
import type { Actor } from './management/domain.ts';
import { mkdtemp, readFile, rm, stat, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  buildGaussianTileGlb,
  estimateSpzWasmBytes,
  IDENTITY_MAT4,
  parseGaussianGlbBuffer,
  parseGaussianPlyBuffer,
  parseSplatBuffer,
  parseSpzBuffer,
  tileGaussianSplat,
} from './gaussianSplatTiler.ts';
import { createGaussianSplatsMiddleware } from './gaussianSplats.ts';
import { readCcFolder } from '../src/gaussianSplats/ccPlacement.ts';

async function decodeSpz(bytes: Buffer) {
  const context = vm.createContext({ window: {}, location: { href: 'https://example.invalid/' }, URL, console,
    TextDecoder, TextEncoder, Uint8Array, WebAssembly, ArrayBuffer, performance, clearTimeout, setTimeout });
  vm.runInContext(await readFile(createRequire(import.meta.url).resolve('@spz-loader/core'), 'utf8'), context);
  const decoded = await context.SpzWasmCore.loadSpz(new Uint8Array(bytes), { unpackOptions: { coordinateSystem: 'UNSPECIFIED' } });
  assert.ok(decoded.positions.every(Number.isFinite));
  return decoded as { positions: Float32Array; numPoints: number };
}

function makeSyntheticSpz(numPoints: number, shDegree: 0 | 1 | 2 | 3, version: 2 | 3 = 3): Buffer {
  const rotBytes = version === 3 ? 4 : 3;
  const shBytes = [0, 9, 24, 45][shDegree];
  const raw = Buffer.alloc(16 + numPoints * (9 + 1 + 3 + 3 + rotBytes + shBytes));
  raw.writeUInt32LE(0x5053474e, 0);
  raw.writeUInt32LE(version, 4);
  raw.writeUInt32LE(numPoints, 8);
  raw[12] = shDegree;
  raw[13] = 12; // fractionalBits
  const posBase = 16;
  const alphaBase = posBase + numPoints * 9;
  const colorBase = alphaBase + numPoints;
  const scaleBase = colorBase + numPoints * 3;
  const rotBase = scaleBase + numPoints * 3;
  const shBase = rotBase + numPoints * rotBytes;
  for (let i = 0; i < numPoints; i++) {
    const x = Math.round(((i % 50) - 25) * (1 << 12));
    const y = Math.round((Math.floor(i / 50) - 10) * (1 << 12));
    const z = Math.round(((i % 7) - 3) * (1 << 12));
    const p = posBase + i * 9;
    raw[p] = x & 0xff; raw[p + 1] = (x >> 8) & 0xff; raw[p + 2] = (x >> 16) & 0xff;
    raw[p + 3] = y & 0xff; raw[p + 4] = (y >> 8) & 0xff; raw[p + 5] = (y >> 16) & 0xff;
    raw[p + 6] = z & 0xff; raw[p + 7] = (z >> 8) & 0xff; raw[p + 8] = (z >> 16) & 0xff;
    raw[alphaBase + i] = 220;
    raw[colorBase + i * 3] = 140; raw[colorBase + i * 3 + 1] = 150; raw[colorBase + i * 3 + 2] = 160;
    raw[scaleBase + i * 3] = 120; raw[scaleBase + i * 3 + 1] = 120; raw[scaleBase + i * 3 + 2] = 120;
    if (version === 2) {
      raw[rotBase + i * 3] = 128; raw[rotBase + i * 3 + 1] = 128; raw[rotBase + i * 3 + 2] = 128;
    } else {
      raw.writeUInt32LE(0, rotBase + i * 4);
    }
    if (shBytes > 0) raw.fill(128, shBase + i * shBytes, shBase + (i + 1) * shBytes);
  }
  return gzipSync(raw, { level: 1 });
}

function makeSyntheticPly(numPoints: number): Buffer {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${numPoints}`,
    'property float x',
    'property float y',
    'property float z',
    'property float f_dc_0',
    'property float f_dc_1',
    'property float f_dc_2',
    'property float opacity',
    'property float scale_0',
    'property float scale_1',
    'property float scale_2',
    'property float rot_0',
    'property float rot_1',
    'property float rot_2',
    'property float rot_3',
    'end_header\n',
  ].join('\n');
  const hBuf = Buffer.from(header, 'ascii');
  const data = Buffer.alloc(numPoints * 14 * 4);
  for (let i = 0; i < numPoints; i++) {
    const off = i * 56;
    data.writeFloatLE(i * 0.5, off);
    data.writeFloatLE((i % 5) * 0.2, off + 4);
    data.writeFloatLE(-i * 0.1, off + 8);
    data.writeFloatLE(0.1, off + 12);
    data.writeFloatLE(0.2, off + 16);
    data.writeFloatLE(0.3, off + 20);
    data.writeFloatLE(2.0, off + 24);
    data.writeFloatLE(-2.5, off + 28);
    data.writeFloatLE(-2.5, off + 32);
    data.writeFloatLE(-2.5, off + 36);
    data.writeFloatLE(1.0, off + 40);
    data.writeFloatLE(0.0, off + 44);
    data.writeFloatLE(0.0, off + 48);
    data.writeFloatLE(0.0, off + 52);
  }
  return Buffer.concat([hBuf, data]);
}

function makeSyntheticSplat(numPoints: number): Buffer {
  const buf = Buffer.alloc(numPoints * 32);
  for (let i = 0; i < numPoints; i++) {
    const off = i * 32;
    buf.writeFloatLE(i * 0.25, off);
    buf.writeFloatLE(i * 0.1, off + 4);
    buf.writeFloatLE(0, off + 8);
    buf.writeFloatLE(0.1, off + 12);
    buf.writeFloatLE(0.1, off + 16);
    buf.writeFloatLE(0.1, off + 20);
    buf[off + 24] = 200; buf[off + 25] = 120; buf[off + 26] = 60; buf[off + 27] = 240;
    buf[off + 28] = 255; buf[off + 29] = 128; buf[off + 30] = 128; buf[off + 31] = 128;
  }
  return buf;
}

test('tiles SPZ v3 GLB into Cesium-compliant 3D Tiles 1.1 and decodes cleanly with @spz-loader/core', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gs-tiler-'));
  try {
    const spzGzip = makeSyntheticSpz(25_000, 3, 3);
    const glb = buildGaussianTileGlb({
      spzGzip,
      numPoints: 25_000,
      shDegree: 3,
      posMin: [-25, -10, -3],
      posMax: [25, 490, 3],
      nodeMatrix: IDENTITY_MAT4,
    });
    const parsed = parseGaussianGlbBuffer(glb);
    assert.equal(parsed.numPoints, 25_000);
    assert.equal(parsed.shDegree, 3);
    assert.equal(parsed.version, 3);

    // Force multi-tile split and SH downgrade to degree 2.
    const result = await tileGaussianSplat(parsed, {
      outputDir: dir,
      maxPointsPerTile: 10_000,
      maxShDegree: 2,
    });

    assert.equal(result.stats.totalPoints, 25_000);
    assert.equal(result.stats.sourceShDegree, 3);
    assert.equal(result.stats.outputShDegree, 2);
    assert.ok(result.stats.tileCount >= 3, `expected >= 3 tiles, got ${result.stats.tileCount}`);
    assert.ok(result.stats.maxPointsPerTile <= 10_000);

    const tileset = JSON.parse(await readFile(result.tilesetPath, 'utf8'));
    assert.equal(tileset.asset.version, '1.1');
    assert.deepEqual(
      tileset.extensions['3DTILES_content_gltf'].extensionsRequired,
      ['KHR_gaussian_splatting', 'KHR_gaussian_splatting_compression_spz_2'],
    );
    assert.equal(tileset.root.children.length, result.stats.tileCount);

    // Verify every generated tile GLB has exact Cesium 1.144 schema (8 SH VEC3 attributes for degree 2, no SH_DEGREE_0) and decodes via real @spz-loader/core WASM.
    let decodedTotal = 0;
    for (const rel of result.tileFiles) {
      const tileBuf = await readFile(join(dir, rel));
      const jLen = tileBuf.readUInt32LE(12);
      const gltf = JSON.parse(tileBuf.subarray(20, 20 + jLen).toString('utf8'));
      const attrs = Object.keys(gltf.meshes[0].primitives[0].attributes);
      assert.ok(!attrs.some(a => a.includes('SH_DEGREE_0')), 'must not include SH_DEGREE_0_COEF_0');
      const shAttrs = attrs.filter(a => a.includes('SH_DEGREE_'));
      assert.equal(shAttrs.length, 8, 'SH degree 2 must have exactly 8 SH attributes');
      for (const name of shAttrs) {
        assert.equal(gltf.accessors[gltf.meshes[0].primitives[0].attributes[name]].type, 'VEC3');
      }
      const binStart = 20 + jLen + 8;
      const bv = gltf.bufferViews[0];
      const spzPayload = tileBuf.subarray(binStart, binStart + bv.byteLength);
      const parsedTile = parseSpzBuffer(spzPayload);
      assert.equal(parsedTile.version, 3);
      assert.equal(parsedTile.shDegree, 2);
      assert.equal(parsedTile.numPoints, gltf.accessors[0].count);
      const decoded = await decodeSpz(spzPayload);
      assert.equal(decoded.numPoints, parsedTile.numPoints);
      decodedTotal += decoded.numPoints;
    }
    assert.equal(decodedTotal, 25_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parses PLY and SPLAT formats into valid SPZ v2 payloads', async () => {
  const plyParsed = parseGaussianPlyBuffer(makeSyntheticPly(120));
  assert.equal(plyParsed.numPoints, 120);
  assert.equal(plyParsed.version, 2);
  assert.equal(plyParsed.shDegree, 0);
  const plyRoundtrip = parseSpzBuffer(gzipSync(plyParsed.raw));
  assert.equal(plyRoundtrip.numPoints, 120);

  const splatParsed = parseSplatBuffer(makeSyntheticSplat(80));
  assert.equal(splatParsed.numPoints, 80);
  assert.equal(splatParsed.version, 2);
  const splatRoundtrip = parseSpzBuffer(gzipSync(splatParsed.raw));
  assert.equal(splatRoundtrip.numPoints, 80);

  const rawSpz = parseSpzBuffer(makeSyntheticSpz(50, 1, 2));
  assert.equal(rawSpz.numPoints, 50);
  assert.equal(rawSpz.shDegree, 1);
  assert.ok(estimateSpzWasmBytes(4_617_592, 3) > 1.6 * 1024 * 1024 * 1024);
});

test('HTTP middleware supports upload, list, serve tileset/glb, patch, and delete with full cleanup', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'gs-http-'));
  const gs = createGaussianSplatsMiddleware({ storageRoot });
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void gs.middleware(req, res, () => {
      res.statusCode = 404;
      res.end('not found');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  try {
    const spz = makeSyntheticSpz(200, 1, 2);
    const importRes = await fetch(`${base}/__gaussian-splats/import?name=test_scene.spz&shDegree=auto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Cesium-Library': '1' },
      body: spz,
    });
    assert.equal(importRes.status, 200);
    const imported = await importRes.json() as { ok: boolean; record: { id: string; tilesetUrl: string; stats: { totalPoints: number } } };
    assert.equal(imported.ok, true);
    assert.equal(imported.record.stats.totalPoints, 200);

    const listRes = await fetch(`${base}/__gaussian-splats/records`);
    const list = await listRes.json() as { records: Array<{ id: string }> };
    assert.equal(list.records.length, 1);

    const tilesetRes = await fetch(`${base}${imported.record.tilesetUrl}`);
    assert.equal(tilesetRes.status, 200);
    const tileset = await tilesetRes.json() as { root: { content?: { uri: string }; children?: Array<{ content: { uri: string } }> } };
    const firstTileUri = tileset.root.content?.uri ?? tileset.root.children?.[0]?.content.uri;
    assert.ok(firstTileUri);
    const tileRes = await fetch(`${base}/__gaussian-splats/files/${imported.record.id}/${firstTileUri}`);
    assert.equal(tileRes.status, 200);
    assert.equal(tileRes.headers.get('content-type'), 'model/gltf-binary');

    // Path traversal blocked
    const escapeRes = await fetch(`${base}/__gaussian-splats/files/${imported.record.id}/..%2F..%2Frecords.json`);
    assert.equal(escapeRes.status, 404);

    // Patch transform + PhotogrammetryEditor authoritative matrix & baseline state
    const savedMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1];
    const savedEditor = {
      version: 1,
      originalMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      origin: [-2800000, 4700000, 3200000],
      pivot: [-2800000, 4700000, 3200000],
      east: 10,
      north: 20,
      up: 30,
      heading: 15,
    };
    const patchRes = await fetch(`${base}/__gaussian-splats/records/${imported.record.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Cesium-Library': '1' },
      body: JSON.stringify({
        visible: false,
        transform: { longitude: 121.0, latitude: 31.0, height: 15 },
        matrix: savedMatrix,
        photogrammetryEditor: savedEditor,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json() as {
      record: { visible: boolean; transform: { longitude: number }; matrix?: number[]; photogrammetryEditor?: typeof savedEditor };
    };
    assert.equal(patched.record.visible, false);
    assert.equal(patched.record.transform.longitude, 121.0);
    assert.deepEqual(patched.record.matrix, savedMatrix);
    assert.deepEqual(patched.record.photogrammetryEditor, savedEditor);

    // Delete cleans up dataset directory
    const datasetDir = join(gs.datasetsRoot, imported.record.id);
    assert.ok((await stat(datasetDir)).isDirectory());
    const delRes = await fetch(`${base}/__gaussian-splats/records/${imported.record.id}`, {
      method: 'DELETE',
      headers: { 'X-Cesium-Library': '1' },
    });
    assert.equal(delRes.status, 200);
    await assert.rejects(() => stat(datasetDir));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(storageRoot, { recursive: true, force: true });
  }
});

test('double PLY retains spacing at projected coordinates and explicit native origin', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gs-coordinates-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ply = (x: number, y: number) => {
    const header = Buffer.from('ply\nformat binary_little_endian 1.0\nelement vertex 2\nproperty double x\nproperty double y\nproperty double z\nend_header\n');
    const data = Buffer.alloc(48);
    data.writeDoubleLE(x); data.writeDoubleLE(y, 24);
    return Buffer.concat([header, data]);
  };
  for (const base of [0, 3400000, 6378137, 9500000]) {
    const parsed = parseGaussianPlyBuffer(ply(base + 0.1, base + 0.3));
    const result = await tileGaussianSplat(parsed, { outputDir: dir, upAxis: 'z-up' });
    assert.equal(result.stats.georeferenced, false);
    const tile = await readFile(join(dir, result.tileFiles[0]));
    const length = tile.readUInt32LE(12);
    const view = JSON.parse(tile.subarray(20, 20 + length).toString()).bufferViews[0];
    const begin = 28 + length + (view.byteOffset ?? 0);
    const { positions } = await decodeSpz(tile.subarray(begin, begin + view.byteLength));
    const distance = positions[3] - positions[0];
    t.diagnostic(`X = ${base}, distance = ${distance} m`);
    assert.ok(Math.abs(distance - 0.2) <= 1 / 4096);
    const native = await tileGaussianSplat(parsed, { outputDir: dir, upAxis: 'z-up', preserveNative: true });
    const transform = JSON.parse(await readFile(native.tilesetPath, 'utf8')).root.transform;
    assert.ok(Math.abs(transform[12] + positions[0] - (base + 0.1)) <= 1 / 4096);
  }
  assert.throws(() => parseGaussianPlyBuffer(ply(NaN, 0)), /有限数值/);
  assert.throws(() => parseGaussianPlyBuffer(ply(-9500000, 9500000)), /跨度/);
  const points = makeSyntheticSpz(10, 0);
  const geo = await tileGaussianSplat(parseSpzBuffer(points), {
    outputDir: dir, rootTransform: [1,0,0,0, 0,1,0,0, 0,0,1,0, 6378137,0,0,1],
  });
  assert.equal(geo.stats.georeferenced, true);
  const plain = await tileGaussianSplat(parseSpzBuffer(points), { outputDir: dir });
  const shifted = await tileGaussianSplat(parseSpzBuffer(points), {
    outputDir: dir, rootTransform: [0,1,0,0, -1,0,0,0, 0,0,1,0, 3400000,500,20,1],
  });
  const [x, y, z] = plain.stats.anchorOrigin!;
  assert.equal(shifted.stats.georeferenced, false);
  assert.deepEqual(shifted.stats.anchorOrigin, [3400000-y, 500+x, 20+z]);
});

test('CC folder pairs by full relative path and rejects incomplete or multi-tile selections', async () => {
  const file = (path: string, text = '') => Object.defineProperty(new File([text], path.split('/').at(-1)!), 'webkitRelativePath', { value: path });
  const matrix = [0,1,0,0, 0,0,1,0, 1,0,0,0, 6378137,0,0,1];
  const manifest = (uri: string, children: object[] = []) => file('CC/tileset.json', JSON.stringify({
    asset: { version: '1.1' }, root: { transform: matrix, content: { uri }, children },
  }));
  const glb = file('CC/0/t 0.glb'), other = file('CC/1/t 0.glb');
  const pair = await readCcFolder([other, manifest('./0/t%200.glb?x=1'), glb]);
  assert.equal(pair.file, glb);
  assert.deepEqual(pair.matrix, matrix);
  await assert.rejects(readCcFolder([other, manifest('0/t%200.glb')]), /找不到/);
  await assert.rejects(readCcFolder([glb, manifest('0/t%200.glb', [{}])]), /多瓦片/);
  await assert.rejects(readCcFolder([glb, manifest('../0/t%200.glb')]), /相对/);
  await assert.rejects(readCcFolder([glb, file('CC/tileset.json', '{}')]));
});

test('CC survey transform is applied once and glTF offsets survive directory, nested GLB and browser import', async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'gs-cc-'));
  const gs = createGaussianSplatsMiddleware({ storageRoot });
  const server = createServer((req, res) => { void gs.middleware(req, res, () => res.end()); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    await new Promise<void>(done => server.close(() => done()));
    await rm(storageRoot, { recursive: true, force: true });
  });
  const host = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const base = host + '/__gaussian-splats';
  const headers = { 'X-Cesium-Library': '1' };
  const root = join(storageRoot, 'CC');
  const nested = join(root, '0');
  await mkdir(nested, { recursive: true });
  const matrix = [0,1,0,0, 0,0,1,0, 1,0,0,0, 6378137,0,0,1];
  const node = [1,0,0,0, 0,0,-1,0, 0,1,0,0, 12,30,-5,1] as const;
  const glb = buildGaussianTileGlb({ spzGzip: makeSyntheticSpz(100, 0), numPoints: 100,
    shDegree: 0, posMin: [-25,-10,-3], posMax: [25,0,3], nodeMatrix: node });
  const source = join(nested, '0.glb');
  await writeFile(source, glb);
  const manifest = JSON.stringify({ asset: { version: '1.1', extras: { ion: { georeferenced: true } } },
    root: { transform: matrix, content: { uri: '0/0.glb' }, boundingVolume: { sphere: [12,5,30,32] } } });
  await writeFile(join(root, 'tileset.json'), manifest);
  const local = (path: string) => fetch(base + '/import-local', { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ path, upAxis: 'y-up' }) });
  const upload = (cc: unknown) => fetch(base + '/import?name=0.glb&upAxis=y-up', { method: 'POST',
    headers: { ...headers, 'X-Cesium-CC-Transform': JSON.stringify(cc) }, body: new Uint8Array(glb) });
  for (const response of [await local(root), await local(source), await upload(matrix)]) {
    assert.equal(response.status, 200);
    const { record } = await response.json() as { record: import('../src/gaussianSplats/types.ts').GaussianSplatRecord };
    assert.equal(record.stats.georeferenced, true);
    assert.equal(record.placementMode, 'native');
    assert.equal(record.upAxis, 'source');
    const url = new URL(record.tilesetUrl, host);
    const result = await (await fetch(url)).json() as { root: { transform: number[]; content: { uri: string } } };
    assert.deepEqual(result.root.transform, matrix);
    const body = await (await fetch(new URL(result.root.content.uri, url))).arrayBuffer();
    assert.deepEqual(parseGaussianGlbBuffer(Buffer.from(body)).nodeMatrix, node);
  }
  for (const bad of [IDENTITY_MAT4, matrix.slice(1), matrix.map((v,i) => i < 4 ? 0 : v), matrix.map((v,i) => i === 3 ? 1 : v)]) {
    assert.equal((await upload(bad)).status, 400);
  }
  await writeFile(join(root, 'tileset.json'), manifest.replace('0/0.glb', '1/0.glb'));
  const unpaired = await (await local(source)).json() as { record: { placementMode: string; upAxis: string } };
  assert.equal(unpaired.record.placementMode, 'mapPick');
  assert.equal(unpaired.record.upAxis, 'y-up');
});

test('managed splats revalidate access, protect incompatible data and release failed jobs', async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'gs-managed-'));
  const options = { storageRoot, requireActor: true, tileTimeoutMs: 60_000 };
  const gs = createGaussianSplatsMiddleware(options);
  const viewer: Actor = { id: 'viewer', displayName: 'test', roles: [], permissions: ['models'], authMode: 'local-account' };
  const editor: Actor = { ...viewer, permissions: ['models', 'resource'] };
  let actor: Actor | undefined;
  let renew: Actor | undefined;
  const server = createServer((req, res) => {
    if (actor) setManagementActor(req, actor, () => renew ?? actor!);
    void gs.middleware(req, res, () => res.end());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(storageRoot, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as {port:number}).port}/__gaussian-splats`;
  const headers = { 'X-Cesium-Library': '1' };
  const put = () => fetch(base + '/import?name=sample.spz', { method: 'POST', headers, body: new Uint8Array(makeSyntheticSpz(50, 0)) });
  assert.equal((await fetch(base + '/records')).status, 401);
  actor = { ...viewer, taskIds: [] };
  assert.equal((await fetch(base + '/records')).status, 403);
  actor = viewer;
  assert.equal((await fetch(base + '/records')).status, 200);
  assert.equal((await put()).status, 403);
  actor = editor;
  assert.equal((await fetch(base + '/import-local', { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(base + '/records', { headers: { 'X-Cesium-Expected-Actor': 'other' } })).status, 403);
  await mkdir(gs.root);
  const records = join(gs.root, 'records.json');
  for (const text of ['{"version":2,"records":[]}', '{"version":1,"records":{}}', '{"version":1,"records":[{}]}', '{']) {
    await writeFile(records, text);
    assert.equal((await put()).status, 422);
    assert.equal(await readFile(records, 'utf8'), text);
    assert.deepEqual(await readdir(gs.datasetsRoot), []);
  }
  await writeFile(records, '{"version":1,"records":[]}');
  const tmp = join(gs.root, '.tmp');
  await rm(tmp, { recursive: true, force: true });
  await writeFile(tmp, 'simulate an unavailable directory');
  assert.equal((await put()).status, 500);
  assert.equal((await (await fetch(base + '/status')).json() as { busy: boolean }).busy, false);
  await rm(tmp);
  options.tileTimeoutMs = 1;
  assert.equal((await put()).status, 504);
  assert.deepEqual(await readdir(gs.datasetsRoot), []);
  options.tileTimeoutMs = 60_000;
  renew = viewer;
  assert.equal((await put()).status, 403);
  renew = undefined;
  const uploaded = await put();
  assert.equal(uploaded.status, 200);
  const { record } = await uploaded.json() as { record: { id: string; updatedAt: string } };
  const path = base + '/records/' + record.id;
  const precondition = { ...headers, 'If-Match': '"' + record.updatedAt + '"', 'Content-Type': 'application/json' };
  const patch = () => fetch(path, { method: 'PATCH', headers: precondition, body: '{"visible":false}' });
  assert.equal((await patch()).status, 200);
  assert.equal((await patch()).status, 409);
  assert.equal((await fetch(path, { method: 'DELETE', headers: precondition })).status, 409);
  renew = viewer;
  assert.equal((await fetch(path, { method: 'DELETE', headers })).status, 403);
  assert.ok((await readFile(records, 'utf8')).includes(record.id));
  renew = undefined;
  actor = { ...editor, permissions: ['models','resource','admin'] };
  const mounted = join(storageRoot, 'mounted');
  await mkdir(mounted);
  await writeFile(join(mounted, '片 01.glb'), Buffer.from('tiny'));
  for (const uri of ['%E7%89%87%2001.glb?version=1', 'https://example.invalid/tile.glb']) {
    await writeFile(join(mounted, 'tileset.json'), JSON.stringify({
      asset: { version: '1.1' }, root: { boundingVolume: { sphere: [3400000,0,0,20] }, content: { uri } },
    }));
    const mount = await fetch(base + '/import-local', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: mounted }),
    });
    assert.equal(mount.status, 200);
    const info = await mount.json() as { record: { stats: { anchorOrigin: number[] }; placementMode: string } };
    assert.equal(info.record.placementMode, 'mapPick');
    assert.deepEqual(info.record.stats.anchorOrigin, [3400000,0,0]);
  }
  actor = viewer;
  assert.ok(!(await (await fetch(base + '/records')).text()).includes('localPath'));
});
