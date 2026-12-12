import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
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
      decodedTotal += parsedTile.numPoints;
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
