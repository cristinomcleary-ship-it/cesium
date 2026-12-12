import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import { join } from 'node:path';
import type { GaussianSplatStats, GaussianSplatUpAxis } from '../src/gaussianSplats/types.ts';

const SPZ_MAGIC = 0x5053474e; // "NGSP"
const SH_FLOATS_BY_DEGREE = [0, 9, 24, 45] as const;
const SH_COEFS_PER_BAND = [0, 3, 5, 7] as const;
const BASE_FLOATS_PER_SPLAT = 14;
const SH_C0 = 0.28209479177387814;
const SPZ_COLOR_SCALE = 0.15;

export type Mat4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export const IDENTITY_MAT4: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

/** Z-up to glTF Y-up rotation: (x, y, z)_zup -> (x, z, -y)_yup. */
export const Z_UP_TO_Y_UP_MAT4: Mat4 = [
  1, 0, 0, 0,
  0, 0, -1, 0,
  0, 1, 0, 0,
  0, 0, 0, 1,
];

/** OpenCV/RDF (x right, y down, z forward) to glTF Y-up (x right, y up, z back): flip Y and Z. */
export const Y_DOWN_TO_Y_UP_MAT4: Mat4 = [
  1, 0, 0, 0,
  0, -1, 0, 0,
  0, 0, -1, 0,
  0, 0, 0, 1,
];

export type ParsedSpz = {
  version: 2 | 3;
  numPoints: number;
  shDegree: 0 | 1 | 2 | 3;
  fractionalBits: number;
  flags: number;
  /** Uncompressed raw SPZ buffer starting at 16-byte header. */
  raw: Buffer;
  sourceOrigin?: [number, number, number];
  /** glTF node matrix (column-major 4x4) from source GLB if present. */
  nodeMatrix: Mat4;
  sourceFormat: 'glb' | 'spz' | 'ply' | 'splat';
};

export type TilingOptions = {
  outputDir: string;
  /** Maximum SH degree to retain (0..3). Defaults to source degree. */
  maxShDegree?: 0 | 1 | 2 | 3;
  /** Maximum splats per tile. Automatically clamped by WASM memory safety ceiling. */
  maxPointsPerTile?: number;
  /** Maximum estimated WASM decode memory per tile in bytes (default 256 MB, vs Cesium's 1.6 GB limit). */
  maxTileWasmBytes?: number;
  /** Coordinate orientation override for non-georeferenced files. */
  upAxis?: GaussianSplatUpAxis;
  /** Optional 3D Tiles root.transform (column-major 4x4) preserved from a companion tileset.json. */
  rootTransform?: Mat4;
  preserveNative?: boolean;
};

export type TilingResult = {
  tilesetPath: string;
  tileFiles: string[];
  stats: GaussianSplatStats;
};

/** Exact same formula used in Cesium's GltfSpzLoader.js. */
export function estimateSpzWasmBytes(numPoints: number, shDegree: number): number {
  const shFloats = SH_FLOATS_BY_DEGREE[shDegree] ?? 0;
  return numPoints * (BASE_FLOATS_PER_SPLAT + shFloats) * 4 * 2;
}

export function safeMaxPointsPerTile(shDegree: number, requestedMaxPoints = 350_000, maxWasmBytes = 256 * 1024 * 1024): number {
  const bytesPerPoint = (BASE_FLOATS_PER_SPLAT + (SH_FLOATS_BY_DEGREE[shDegree] ?? 0)) * 8;
  const wasmLimitPoints = Math.max(10_000, Math.floor(maxWasmBytes / bytesPerPoint));
  return Math.max(10_000, Math.min(requestedMaxPoints, wasmLimitPoints));
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value);
}

function readSigned24(buf: Buffer, offset: number): number {
  const value = buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16);
  return (value & 0x800000) ? (value | ~0xffffff) : value;
}

function writeSigned24(buf: Buffer, offset: number, value: number): void {
  const clamped = Math.round(value);
  if (!Number.isFinite(clamped) || clamped < -8_388_608 || clamped > 8_388_607) {
    throw new Error('坐标超出 SPZ 编码范围，请分区导入');
  }
  buf[offset] = clamped & 0xff;
  buf[offset + 1] = (clamped >> 8) & 0xff;
  buf[offset + 2] = (clamped >> 16) & 0xff;
}

// Leave room for the host, the partition arrays and a tile being compressed.
function rawBudget(): number {
  return Math.max(1, Math.min(2 ** 31, Math.floor((freemem() - 256 * 1024 ** 2) / 2.5)));
}

function checkCapacity(bytes: number): void {
  if (bytes > rawBudget()) throw new Error('高斯切片预计内存不足，请分区导入或释放内存后重试');
}

type XYZ = [number, number, number];
function positionEncoding(count: number, at: (i: number) => XYZ) {
  const min: XYZ = [Infinity, Infinity, Infinity];
  const max: XYZ = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const point = at(i);
    for (let k = 0; k < 3; k++) {
      if (!Number.isFinite(point[k])) throw new Error('高斯点坐标必须为有限数值');
      min[k] = Math.min(min[k], point[k]);
      max[k] = Math.max(max[k], point[k]);
    }
  }
  const origin: XYZ = [0, 0, 0];
  let extent = 0;
  for (let k = 0; k < 3; k++) {
    if (Math.max(Math.abs(min[k]), Math.abs(max[k])) * 4096 > 8_388_607) {
      origin[k] = min[k] / 2 + max[k] / 2;
    }
    extent = Math.max(extent, max[k] - origin[k], origin[k] - min[k]);
  }
  let fractionalBits = 12;
  while (fractionalBits > 0 && extent * (1 << fractionalBits) > 8_388_607) fractionalBits--;
  if (extent > 8_388_607) throw new Error('高斯点跨度超出 SPZ 编码范围，请分区导入');
  return { origin, fractionalBits };
}

// Only consider a declared transform or a 3D Tiles volume, never raw PLY/SPLAT magnitudes.
export function likelyEarthCentered(radius: number): boolean {
  return radius >= 6_300_000 && radius <= 6_500_000;
}

function isGzip(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function parseRawSpz(raw: Buffer, nodeMatrix: Mat4, sourceFormat: ParsedSpz['sourceFormat']): ParsedSpz {
  if (raw.length < 16) throw new Error('SPZ 数据头长度不足');
  const magic = raw.readUInt32LE(0);
  if (magic !== SPZ_MAGIC) throw new Error('无效的 SPZ 文件标识（缺少 NGSP 文件头）');
  const version = raw.readUInt32LE(4);
  if (version !== 2 && version !== 3) throw new Error(`不支持的 SPZ 版本（v${version}），目前支持 v2 和 v3`);
  const numPoints = raw.readUInt32LE(8);
  if (numPoints <= 0) throw new Error('SPZ 文件中不包含任何高斯点');
  const shDegree = raw[12];
  if (shDegree > 3) throw new Error(`不支持的球谐阶数：${shDegree}`);
  const fractionalBits = raw[13];
  if (fractionalBits > 30) throw new Error('SPZ 坐标精度参数无效');
  const flags = raw[14];
  const rotBytes = version === 3 ? 4 : 3;
  const shBytes = SH_FLOATS_BY_DEGREE[shDegree];
  const expectedLength = 16 + numPoints * (9 + 1 + 3 + 3 + rotBytes + shBytes);
  if (raw.length < expectedLength) {
    throw new Error(`SPZ 数据不完整：期望 ${expectedLength} 字节，实际 ${raw.length} 字节`);
  }
  return {
    version,
    numPoints,
    shDegree: shDegree as 0 | 1 | 2 | 3,
    fractionalBits,
    flags,
    raw,
    nodeMatrix,
    sourceFormat,
  };
}

export function parseSpzBuffer(input: Buffer, nodeMatrix: Mat4 = IDENTITY_MAT4, sourceFormat: ParsedSpz['sourceFormat'] = 'spz'): ParsedSpz {
  const raw = isGzip(input) ? gunzipSync(input, { maxOutputLength: rawBudget() }) : input;
  return parseRawSpz(raw, nodeMatrix, sourceFormat);
}

/** Extract SPZ payload & node transform from a 3DGS GLB (KHR_gaussian_splatting_compression_spz_2). */
export function parseGaussianGlbBuffer(glb: Buffer): ParsedSpz {
  if (glb.length < 20) throw new Error('GLB 文件过小或已损坏');
  if (glb.toString('ascii', 0, 4) !== 'glTF') throw new Error('文件不是有效的 GLB（缺少 glTF 文件头）');
  const glbVersion = glb.readUInt32LE(4);
  if (glbVersion !== 2) throw new Error(`不支持的 GLB 版本：${glbVersion}`);
  const jsonLength = glb.readUInt32LE(12);
  if (jsonLength > 32 * 1024 * 1024) throw new Error('GLB 描述块过大，无法安全检查');
  const jsonType = glb.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a || 20 + jsonLength > glb.length) throw new Error('GLB JSON 块结构无效');
  const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8')) as {
    extensionsUsed?: string[];
    extensionsRequired?: string[];
    bufferViews?: Array<{ byteOffset?: number; byteLength: number }>;
    meshes?: Array<{
      primitives?: Array<{
        extensions?: {
          KHR_gaussian_splatting?: {
            extensions?: {
              KHR_gaussian_splatting_compression_spz_2?: { bufferView: number };
            };
          };
          KHR_spz_gaussian_splats_compression?: { bufferView: number };
        };
      }>;
    }>;
    nodes?: Array<{ matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }>;
  };

  const primitive = gltf.meshes?.[0]?.primitives?.[0];
  const spzExt = primitive?.extensions?.KHR_gaussian_splatting?.extensions?.KHR_gaussian_splatting_compression_spz_2
    ?? primitive?.extensions?.KHR_spz_gaussian_splats_compression;
  if (!spzExt || typeof spzExt.bufferView !== 'number') {
    throw new Error('该 GLB 不包含 KHR_gaussian_splatting SPZ 高斯泼溅数据；普通三角网格模型请使用“工程模型”面板导入。');
  }
  const bv = gltf.bufferViews?.[spzExt.bufferView];
  if (!bv) throw new Error('GLB 中的 SPZ bufferView 索引无效');

  const binHeaderOffset = 20 + jsonLength;
  if (binHeaderOffset + 8 > glb.length) throw new Error('GLB 缺少 BIN 数据块');
  const binLength = glb.readUInt32LE(binHeaderOffset);
  const binType = glb.readUInt32LE(binHeaderOffset + 4);
  if (binType !== 0x004e4942) throw new Error('GLB 二进制块标识无效');
  const binStart = binHeaderOffset + 8;
  const bvOffset = bv.byteOffset ?? 0;
  if (bvOffset + bv.byteLength > binLength || binStart + bvOffset + bv.byteLength > glb.length) {
    throw new Error('GLB SPZ 数据块越界');
  }

  let nodeMatrix: Mat4 = IDENTITY_MAT4;
  const node = gltf.nodes?.[0];
  if (Array.isArray(node?.matrix) && node.matrix.length === 16 && node.matrix.every(Number.isFinite)) {
    nodeMatrix = [...node.matrix] as unknown as Mat4;
  } else if (node?.translation && node.translation.length === 3) {
    nodeMatrix = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      node.translation[0], node.translation[1], node.translation[2], 1,
    ];
  }

  const spzPayload = glb.subarray(binStart + bvOffset, binStart + bvOffset + bv.byteLength);
  return parseSpzBuffer(spzPayload, nodeMatrix, 'glb');
}

type PlyProperty = { name: string; type: string; offset: number; size: number };

const PLY_TYPE_SIZE: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

function readPlyScalar(buf: Buffer, offset: number, type: string): number {
  switch (type) {
    case 'float': case 'float32': return buf.readFloatLE(offset);
    case 'double': case 'float64': return buf.readDoubleLE(offset);
    case 'uchar': case 'uint8': return buf.readUInt8(offset);
    case 'char': case 'int8': return buf.readInt8(offset);
    case 'ushort': case 'uint16': return buf.readUInt16LE(offset);
    case 'short': case 'int16': return buf.readInt16LE(offset);
    case 'uint': case 'uint32': return buf.readUInt32LE(offset);
    case 'int': case 'int32': return buf.readInt32LE(offset);
    default: return 0;
  }
}

/** Parse standard 3DGS binary_little_endian PLY and encode into SPZ v2 buffer. */
export function parseGaussianPlyBuffer(ply: Buffer): ParsedSpz {
  const headerEndMarker = Buffer.from('end_header\n');
  const headerEndCrlf = Buffer.from('end_header\r\n');
  const prefix = ply.subarray(0, 1024 * 1024);
  let headerEnd = prefix.indexOf(headerEndMarker);
  let dataOffset = headerEnd >= 0 ? headerEnd + headerEndMarker.length : -1;
  if (headerEnd < 0) {
    headerEnd = prefix.indexOf(headerEndCrlf);
    dataOffset = headerEnd >= 0 ? headerEnd + headerEndCrlf.length : -1;
  }
  if (headerEnd < 0 || dataOffset < 0) throw new Error('PLY 文件头格式无效（缺少 end_header 或超过 1 MiB）');

  const headerText = ply.subarray(0, headerEnd).toString('ascii');
  const lines = headerText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== 'ply') throw new Error('文件不是有效的 PLY 文件');
  if (!lines.some(line => /^format\s+binary_little_endian\s+/i.test(line))) {
    throw new Error('仅支持 binary_little_endian 格式的 3DGS PLY 文件');
  }

  let inVertexElement = false;
  let numPoints = 0;
  let stride = 0;
  const props = new Map<string, PlyProperty>();
  for (const line of lines) {
    if (line.startsWith('element ')) {
      const parts = line.split(/\s+/);
      inVertexElement = parts[1] === 'vertex';
      if (inVertexElement) numPoints = Number.parseInt(parts[2] ?? '0', 10);
      continue;
    }
    if (!inVertexElement || !line.startsWith('property ')) continue;
    const parts = line.split(/\s+/);
    if (parts[1] === 'list') throw new Error('暂不支持含列表属性的 PLY 顶点元素');
    const type = parts[1];
    const name = parts[2];
    const size = PLY_TYPE_SIZE[type];
    if (!size || !name) throw new Error(`不支持的 PLY 属性类型：${type}`);
    props.set(name, { name, type, offset: stride, size });
    stride += size;
  }

  if (!Number.isInteger(numPoints) || numPoints <= 0) throw new Error('PLY 文件不包含有效顶点');
  if (!props.has('x') || !props.has('y') || !props.has('z')) throw new Error('PLY 文件缺少 x/y/z 坐标属性');
  if (dataOffset + numPoints * stride > ply.length) throw new Error('PLY 二进制顶点数据不完整');

  const px = props.get('x')!;
  const py = props.get('y')!;
  const pz = props.get('z')!;
  const pOp = props.get('opacity');
  const pDc = [props.get('f_dc_0'), props.get('f_dc_1'), props.get('f_dc_2')];
  const pRgb = [props.get('red'), props.get('green'), props.get('blue')];
  const pScale = [props.get('scale_0'), props.get('scale_1'), props.get('scale_2')];
  const pRot = [props.get('rot_0'), props.get('rot_1'), props.get('rot_2'), props.get('rot_3')];

  let restCount = 0;
  while (props.has(`f_rest_${restCount}`)) restCount += 1;
  const shDegree: 0 | 1 | 2 | 3 = restCount >= 45 ? 3 : restCount >= 24 ? 2 : restCount >= 9 ? 1 : 0;
  const shFloats = SH_FLOATS_BY_DEGREE[shDegree];
  const restPerChannel = shFloats / 3;
  const pRest: PlyProperty[] = [];
  for (let i = 0; i < shFloats; i++) pRest.push(props.get(`f_rest_${i}`)!);

  checkCapacity(16 + numPoints * (19 + shFloats));
  const { origin, fractionalBits } = positionEncoding(numPoints, i => {
    const base = dataOffset + i * stride;
    return [
      readPlyScalar(ply, base + px.offset, px.type),
      readPlyScalar(ply, base + py.offset, py.type),
      readPlyScalar(ply, base + pz.offset, pz.type),
    ];
  });
  const posScale = 1 << fractionalBits;

  const rotBytes = 3; // SPZ v2
  const raw = Buffer.allocUnsafe(16 + numPoints * (9 + 1 + 3 + 3 + rotBytes + shFloats));
  raw.writeUInt32LE(SPZ_MAGIC, 0);
  raw.writeUInt32LE(2, 4);
  raw.writeUInt32LE(numPoints, 8);
  raw[12] = shDegree;
  raw[13] = fractionalBits;
  raw[14] = 0;
  raw[15] = 0;

  const posBase = 16;
  const alphaBase = posBase + numPoints * 9;
  const colorBase = alphaBase + numPoints;
  const scaleBase = colorBase + numPoints * 3;
  const rotBase = scaleBase + numPoints * 3;
  const shBase = rotBase + numPoints * rotBytes;

  for (let i = 0; i < numPoints; i++) {
    const base = dataOffset + i * stride;
    const x = readPlyScalar(ply, base + px.offset, px.type);
    const y = readPlyScalar(ply, base + py.offset, py.type);
    const z = readPlyScalar(ply, base + pz.offset, pz.type);
    writeSigned24(raw, posBase + i * 9, (x - origin[0]) * posScale);
    writeSigned24(raw, posBase + i * 9 + 3, (y - origin[1]) * posScale);
    writeSigned24(raw, posBase + i * 9 + 6, (z - origin[2]) * posScale);

    const opacityLogit = pOp ? readPlyScalar(ply, base + pOp.offset, pOp.type) : 4.0;
    const alpha = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, opacityLogit))));
    raw[alphaBase + i] = clampByte(alpha * 255);

    for (let c = 0; c < 3; c++) {
      let dc = 0;
      if (pDc[c]) dc = readPlyScalar(ply, base + pDc[c]!.offset, pDc[c]!.type);
      else if (pRgb[c]) dc = (readPlyScalar(ply, base + pRgb[c]!.offset, pRgb[c]!.type) / 255 - 0.5) / SH_C0;
      raw[colorBase + i * 3 + c] = clampByte((dc * SPZ_COLOR_SCALE + 0.5) * 255);
    }

    for (let c = 0; c < 3; c++) {
      const logScale = pScale[c] ? readPlyScalar(ply, base + pScale[c]!.offset, pScale[c]!.type) : -4.0;
      raw[scaleBase + i * 3 + c] = clampByte((logScale + 10.0) * 16.0);
    }

    let rw = pRot[0] ? readPlyScalar(ply, base + pRot[0].offset, pRot[0].type) : 1;
    let rx = pRot[1] ? readPlyScalar(ply, base + pRot[1].offset, pRot[1].type) : 0;
    let ry = pRot[2] ? readPlyScalar(ply, base + pRot[2].offset, pRot[2].type) : 0;
    let rz = pRot[3] ? readPlyScalar(ply, base + pRot[3].offset, pRot[3].type) : 0;
    const norm = Math.hypot(rw, rx, ry, rz) || 1;
    const sign = rw < 0 ? -1 : 1;
    raw[rotBase + i * 3] = clampByte((rx / norm * sign) * 127.5 + 127.5);
    raw[rotBase + i * 3 + 1] = clampByte((ry / norm * sign) * 127.5 + 127.5);
    raw[rotBase + i * 3 + 2] = clampByte((rz / norm * sign) * 127.5 + 127.5);

    if (shFloats > 0) {
      const dst = shBase + i * shFloats;
      // PLY stores f_rest channel-major: R[0..K-1], G[0..K-1], B[0..K-1].
      // SPZ stores coefficient-major: coef0(R,G,B), coef1(R,G,B), ...
      for (let coef = 0; coef < restPerChannel; coef++) {
        for (let c = 0; c < 3; c++) {
          const prop = pRest[c * restPerChannel + coef];
          const val = readPlyScalar(ply, base + prop.offset, prop.type);
          raw[dst + coef * 3 + c] = clampByte(val * 128 + 128);
        }
      }
    }
  }

  return { ...parseRawSpz(raw, Y_DOWN_TO_Y_UP_MAT4, 'ply'), sourceOrigin: origin };
}

/** Parse classic antimatter15 .splat format (32 bytes per point) into SPZ v2. */
export function parseSplatBuffer(buf: Buffer): ParsedSpz {
  if (buf.length < 32 || buf.length % 32 !== 0) {
    throw new Error('无效的 .splat 文件（文件长度必须是 32 字节的整数倍）');
  }
  const numPoints = buf.length / 32;
  checkCapacity(16 + numPoints * 19);
  const { origin, fractionalBits } = positionEncoding(numPoints, i =>
    [buf.readFloatLE(i * 32), buf.readFloatLE(i * 32 + 4), buf.readFloatLE(i * 32 + 8)]);
  const posScale = 1 << fractionalBits;

  const raw = Buffer.allocUnsafe(16 + numPoints * (9 + 1 + 3 + 3 + 3));
  raw.writeUInt32LE(SPZ_MAGIC, 0);
  raw.writeUInt32LE(2, 4);
  raw.writeUInt32LE(numPoints, 8);
  raw[12] = 0;
  raw[13] = fractionalBits;
  raw[14] = 0;
  raw[15] = 0;

  const posBase = 16;
  const alphaBase = posBase + numPoints * 9;
  const colorBase = alphaBase + numPoints;
  const scaleBase = colorBase + numPoints * 3;
  const rotBase = scaleBase + numPoints * 3;

  for (let i = 0; i < numPoints; i++) {
    const off = i * 32;
    writeSigned24(raw, posBase + i * 9, (buf.readFloatLE(off) - origin[0]) * posScale);
    writeSigned24(raw, posBase + i * 9 + 3, (buf.readFloatLE(off + 4) - origin[1]) * posScale);
    writeSigned24(raw, posBase + i * 9 + 6, (buf.readFloatLE(off + 8) - origin[2]) * posScale);

    const sx = Math.log(Math.max(1e-6, buf.readFloatLE(off + 12)));
    const sy = Math.log(Math.max(1e-6, buf.readFloatLE(off + 16)));
    const sz = Math.log(Math.max(1e-6, buf.readFloatLE(off + 20)));
    raw[scaleBase + i * 3] = clampByte((sx + 10.0) * 16.0);
    raw[scaleBase + i * 3 + 1] = clampByte((sy + 10.0) * 16.0);
    raw[scaleBase + i * 3 + 2] = clampByte((sz + 10.0) * 16.0);

    for (let c = 0; c < 3; c++) {
      const dc = (buf[off + 24 + c] / 255 - 0.5) / SH_C0;
      raw[colorBase + i * 3 + c] = clampByte((dc * SPZ_COLOR_SCALE + 0.5) * 255);
    }
    raw[alphaBase + i] = buf[off + 27];

    const rw = (buf[off + 28] - 128) / 128;
    const rx = (buf[off + 29] - 128) / 128;
    const ry = (buf[off + 30] - 128) / 128;
    const rz = (buf[off + 31] - 128) / 128;
    const norm = Math.hypot(rw, rx, ry, rz) || 1;
    const sign = rw < 0 ? -1 : 1;
    raw[rotBase + i * 3] = clampByte((rx / norm * sign) * 127.5 + 127.5);
    raw[rotBase + i * 3 + 1] = clampByte((ry / norm * sign) * 127.5 + 127.5);
    raw[rotBase + i * 3 + 2] = clampByte((rz / norm * sign) * 127.5 + 127.5);
  }

  return { ...parseRawSpz(raw, Y_DOWN_TO_Y_UP_MAT4, 'splat'), sourceOrigin: origin };
}

export function parseGaussianSource(buffer: Buffer, extension: string): ParsedSpz {
  const ext = extension.toLowerCase().replace(/^\./, '');
  if (ext === 'glb') return parseGaussianGlbBuffer(buffer);
  if (ext === 'spz') return parseSpzBuffer(buffer, IDENTITY_MAT4, 'spz');
  if (ext === 'ply') return parseGaussianPlyBuffer(buffer);
  if (ext === 'splat') return parseSplatBuffer(buffer);
  throw new Error(`不支持的高斯泼溅文件格式：.${ext}（支持 .glb、.spz、.ply、.splat）`);
}

function resolveNodeMatrix(parsed: ParsedSpz, upAxis: GaussianSplatUpAxis | undefined): Mat4 {
  if (!upAxis || upAxis === 'source') return parsed.nodeMatrix;
  if (upAxis === 'z-up') return Z_UP_TO_Y_UP_MAT4;
  if (upAxis === 'y-down') return Y_DOWN_TO_Y_UP_MAT4;
  return IDENTITY_MAT4; // y-up
}

/** Transform local SPZ point through nodeMatrix (glTF Y-up) and Cesium's Y-up->Z-up axis correction. */
function transformToTileZUp(x: number, y: number, z: number, m: Mat4): [number, number, number] {
  const gx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const gy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const gz = m[2] * x + m[6] * y + m[10] * z + m[14];
  // AxisCorrectionMatrix(Axis.Y, Axis.X) maps glTF (gx, gy, gz) -> 3D Tiles Z-up (gx, -gz, gy)
  return [gx, -gz, gy];
}

function boundingBoxFromMinMax(min: [number, number, number], max: [number, number, number]): number[] {
  const cx = (min[0] + max[0]) * 0.5;
  const cy = (min[1] + max[1]) * 0.5;
  const cz = (min[2] + max[2]) * 0.5;
  const hx = Math.max(0.01, (max[0] - min[0]) * 0.5);
  const hy = Math.max(0.01, (max[1] - min[1]) * 0.5);
  const hz = Math.max(0.01, (max[2] - min[2]) * 0.5);
  return [cx, cy, cz, hx, 0, 0, 0, hy, 0, 0, 0, hz];
}

/** Slice a subset of points from a ParsedSpz directly at the byte level (lossless, supports v2 & v3). */
function sliceSpzRaw(parsed: ParsedSpz, indices: Uint32Array, targetShDegree: 0 | 1 | 2 | 3): {
  spzGzip: Buffer;
  posMin: [number, number, number];
  posMax: [number, number, number];
} {
  const src = parsed.raw;
  const srcN = parsed.numPoints;
  const dstN = indices.length;
  const rotBytes = parsed.version === 3 ? 4 : 3;
  const srcShBytes = SH_FLOATS_BY_DEGREE[parsed.shDegree];
  const dstShBytes = SH_FLOATS_BY_DEGREE[targetShDegree];

  const srcPosBase = 16;
  const srcAlphaBase = srcPosBase + srcN * 9;
  const srcColorBase = srcAlphaBase + srcN;
  const srcScaleBase = srcColorBase + srcN * 3;
  const srcRotBase = srcScaleBase + srcN * 3;
  const srcShBase = srcRotBase + srcN * rotBytes;

  const dst = Buffer.allocUnsafe(16 + dstN * (9 + 1 + 3 + 3 + rotBytes + dstShBytes));
  dst.writeUInt32LE(SPZ_MAGIC, 0);
  dst.writeUInt32LE(parsed.version, 4);
  dst.writeUInt32LE(dstN, 8);
  dst[12] = targetShDegree;
  dst[13] = parsed.fractionalBits;
  dst[14] = parsed.flags;
  dst[15] = 0;

  const dstPosBase = 16;
  const dstAlphaBase = dstPosBase + dstN * 9;
  const dstColorBase = dstAlphaBase + dstN;
  const dstScaleBase = dstColorBase + dstN * 3;
  const dstRotBase = dstScaleBase + dstN * 3;
  const dstShBase = dstRotBase + dstN * rotBytes;

  const invScale = 1 / (1 << parsed.fractionalBits);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let j = 0; j < dstN; j++) {
    const i = indices[j];
    const sp = srcPosBase + i * 9;
    const dp = dstPosBase + j * 9;
    dst[dp] = src[sp]; dst[dp + 1] = src[sp + 1]; dst[dp + 2] = src[sp + 2];
    dst[dp + 3] = src[sp + 3]; dst[dp + 4] = src[sp + 4]; dst[dp + 5] = src[sp + 5];
    dst[dp + 6] = src[sp + 6]; dst[dp + 7] = src[sp + 7]; dst[dp + 8] = src[sp + 8];

    const px = readSigned24(src, sp) * invScale;
    const py = readSigned24(src, sp + 3) * invScale;
    const pz = readSigned24(src, sp + 6) * invScale;
    if (px < minX) minX = px; if (px > maxX) maxX = px;
    if (py < minY) minY = py; if (py > maxY) maxY = py;
    if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;

    dst[dstAlphaBase + j] = src[srcAlphaBase + i];

    const sc = srcColorBase + i * 3;
    const dc = dstColorBase + j * 3;
    dst[dc] = src[sc]; dst[dc + 1] = src[sc + 1]; dst[dc + 2] = src[sc + 2];

    const ss = srcScaleBase + i * 3;
    const ds = dstScaleBase + j * 3;
    dst[ds] = src[ss]; dst[ds + 1] = src[ss + 1]; dst[ds + 2] = src[ss + 2];

    const sr = srcRotBase + i * rotBytes;
    const dr = dstRotBase + j * rotBytes;
    dst[dr] = src[sr]; dst[dr + 1] = src[sr + 1]; dst[dr + 2] = src[sr + 2];
    if (rotBytes === 4) dst[dr + 3] = src[sr + 3];

    if (dstShBytes > 0) {
      src.copy(dst, dstShBase + j * dstShBytes, srcShBase + i * srcShBytes, srcShBase + i * srcShBytes + dstShBytes);
    }
  }

  return {
    spzGzip: gzipSync(dst, { level: 1 }),
    posMin: [minX, minY, minZ],
    posMax: [maxX, maxY, maxZ],
  };
}

/** Build a Cesium 1.144-compliant Gaussian Splatting GLB containing one SPZ payload. */
export function buildGaussianTileGlb(options: {
  spzGzip: Buffer;
  numPoints: number;
  shDegree: 0 | 1 | 2 | 3;
  posMin: [number, number, number];
  posMax: [number, number, number];
  nodeMatrix: Mat4;
}): Buffer {
  const { spzGzip, numPoints, shDegree, posMin, posMax, nodeMatrix } = options;
  const accessors: Array<Record<string, unknown>> = [
    { componentType: 5126, count: numPoints, type: 'VEC3', min: posMin, max: posMax },
    { componentType: 5121, normalized: true, count: numPoints, type: 'VEC4' },
    { componentType: 5126, count: numPoints, type: 'VEC3' },
    { componentType: 5126, count: numPoints, type: 'VEC4' },
  ];
  const attributes: Record<string, number> = {
    POSITION: 0,
    COLOR_0: 1,
    'KHR_gaussian_splatting:SCALE': 2,
    'KHR_gaussian_splatting:ROTATION': 3,
  };
  // Cesium 1.144 expects ONLY SH_DEGREE_1..3 as VEC3 accessors (no SH_DEGREE_0_COEF_0).
  for (let degree = 1; degree <= shDegree; degree++) {
    const coefCount = SH_COEFS_PER_BAND[degree];
    for (let coef = 0; coef < coefCount; coef++) {
      const idx = accessors.length;
      accessors.push({ componentType: 5126, count: numPoints, type: 'VEC3' });
      attributes[`KHR_gaussian_splatting:SH_DEGREE_${degree}_COEF_${coef}`] = idx;
    }
  }

  const gltf = {
    asset: { version: '2.0', generator: 'CesiumEngineeringViewer-GaussianSplatTiler' },
    extensionsUsed: [
      'KHR_materials_unlit',
      'KHR_gaussian_splatting',
      'KHR_gaussian_splatting_compression_spz_2',
    ],
    extensionsRequired: [
      'KHR_gaussian_splatting',
      'KHR_gaussian_splatting_compression_spz_2',
    ],
    buffers: [{ byteLength: spzGzip.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: spzGzip.length }],
    accessors,
    materials: [{ extensions: { KHR_materials_unlit: {} } }],
    meshes: [{
      primitives: [{
        attributes,
        material: 0,
        mode: 0,
        extensions: {
          KHR_gaussian_splatting: {
            kernel: 'ellipse',
            colorSpace: 'srgb_rec709_display',
            projection: 'perspective',
            sortingMethod: 'cameraDistance',
            extensions: {
              KHR_gaussian_splatting_compression_spz_2: {
                bufferView: 0,
              },
            },
          },
        },
      }],
    }],
    nodes: [{ matrix: [...nodeMatrix], mesh: 0 }],
    scene: 0,
    scenes: [{ nodes: [0] }],
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkLen = jsonRaw.length + jsonPad;
  const binPad = (4 - (spzGzip.length % 4)) % 4;
  const binChunkLen = spzGzip.length + binPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;

  const out = Buffer.allocUnsafe(totalLen);
  out.write('glTF', 0, 4, 'ascii');
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);

  out.writeUInt32LE(jsonChunkLen, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonRaw.copy(out, 20);
  if (jsonPad) out.fill(0x20, 20 + jsonRaw.length, 20 + jsonChunkLen);

  const binHeader = 20 + jsonChunkLen;
  out.writeUInt32LE(binChunkLen, binHeader);
  out.writeUInt32LE(0x004e4942, binHeader + 4); // BIN
  spzGzip.copy(out, binHeader + 8);
  if (binPad) out.fill(0x00, binHeader + 8 + spzGzip.length, totalLen);

  return out;
}

type SpatialPartition = {
  indices: Uint32Array;
  tileMin: [number, number, number];
  tileMax: [number, number, number];
};

/** Recursive longest-axis spatial partition so each leaf tile is spatially compact and below maxPoints. */
function partitionSpatially(
  xs: Float32Array,
  ys: Float32Array,
  zs: Float32Array,
  maxPointsPerTile: number,
): SpatialPartition[] {
  const n = xs.length;
  const indices = new Uint32Array(n);
  for (let i = 0; i < n; i++) indices[i] = i;

  const leaves: SpatialPartition[] = [];
  const stack: Array<{ start: number; end: number }> = [{ start: 0, end: n }];

  while (stack.length > 0) {
    const { start, end } = stack.pop()!;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = start; k < end; k++) {
      const i = indices[k];
      const x = xs[i], y = ys[i], z = zs[i];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }

    const count = end - start;
    if (count <= maxPointsPerTile) {
      leaves.push({
        indices: indices.subarray(start, end),
        tileMin: [minX, minY, minZ],
        tileMax: [maxX, maxY, maxZ],
      });
      continue;
    }

    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const axis = dx >= dy && dx >= dz ? xs : dy >= dz ? ys : zs;
    const pivot = dx >= dy && dx >= dz ? (minX + maxX) * 0.5 : dy >= dz ? (minY + maxY) * 0.5 : (minZ + maxZ) * 0.5;

    let left = start;
    let right = end - 1;
    while (left <= right) {
      while (left <= right && axis[indices[left]] < pivot) left++;
      while (left <= right && axis[indices[right]] >= pivot) right--;
      if (left < right) {
        const tmp = indices[left];
        indices[left] = indices[right];
        indices[right] = tmp;
        left++;
        right--;
      }
    }

    // Fallback to exact midpoint split when points are degenerate along pivot.
    const split = left > start && left < end ? left : start + ((count) >>> 1);
    stack.push({ start: split, end }, { start, end: split });
  }

  return leaves;
}

/** Tile any ParsedSpz into a Cesium 1.144 3D Tiles 1.1 directory with safe SPZ GLB tiles. */
export async function tileGaussianSplat(parsed: ParsedSpz, options: TilingOptions): Promise<TilingResult> {
  const outputShDegree = Math.min(parsed.shDegree, options.maxShDegree ?? parsed.shDegree) as 0 | 1 | 2 | 3;
  const maxPointsPerTile = safeMaxPointsPerTile(
    outputShDegree,
    options.maxPointsPerTile ?? 350_000,
    options.maxTileWasmBytes ?? 256 * 1024 * 1024,
  );
  const nodeMatrix = resolveNodeMatrix(parsed, options.upAxis);

  const n = parsed.numPoints;
  if (n * 24 + 128 * 1024 ** 2 > freemem()) throw new Error('高斯分块内存不足，请分区导入');
  const invScale = 1 / (1 << parsed.fractionalBits);
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  const zs = new Float32Array(n);

  let rootMinX = Infinity, rootMinY = Infinity, rootMinZ = Infinity;
  let rootMaxX = -Infinity, rootMaxY = -Infinity, rootMaxZ = -Infinity;

  for (let i = 0; i < n; i++) {
    const off = 16 + i * 9;
    const lx = readSigned24(parsed.raw, off) * invScale;
    const ly = readSigned24(parsed.raw, off + 3) * invScale;
    const lz = readSigned24(parsed.raw, off + 6) * invScale;
    const [tx, ty, tz] = transformToTileZUp(lx, ly, lz, nodeMatrix);
    xs[i] = tx; ys[i] = ty; zs[i] = tz;
    if (tx < rootMinX) rootMinX = tx; if (tx > rootMaxX) rootMaxX = tx;
    if (ty < rootMinY) rootMinY = ty; if (ty > rootMaxY) rootMaxY = ty;
    if (tz < rootMinZ) rootMinZ = tz; if (tz > rootMaxZ) rootMaxZ = tz;
  }

  const partitions = partitionSpatially(xs, ys, zs, maxPointsPerTile);
  const tilesDir = join(options.outputDir, 'tiles');
  await mkdir(tilesDir, { recursive: true });

  // Compute robust core bounds & bottom-center anchor (p1/p2/p50/p99) so rare outlier floaters
  // hundreds of meters below/above the scene never lift the real ground off the surface.
  const sampleStep = Math.max(1, Math.floor(n / 100_000));
  const sampleCount = Math.ceil(n / sampleStep);
  const sx = new Float32Array(sampleCount);
  const sy = new Float32Array(sampleCount);
  const sz = new Float32Array(sampleCount);
  let si = 0;
  for (let i = 0; i < n && si < sampleCount; i += sampleStep) {
    sx[si] = xs[i];
    sy[si] = ys[i];
    sz[si] = zs[i];
    si += 1;
  }
  const sxView = sx.subarray(0, si).sort();
  const syView = sy.subarray(0, si).sort();
  const szView = sz.subarray(0, si).sort();
  const quantile = (arr: Float32Array, q: number): number => arr[Math.max(0, Math.min(arr.length - 1, Math.floor((arr.length - 1) * q)))];
  const coreBounds: [number, number, number, number, number, number] = [
    quantile(sxView, 0.01),
    quantile(syView, 0.01),
    quantile(szView, 0.01),
    quantile(sxView, 0.99),
    quantile(syView, 0.99),
    quantile(szView, 0.99),
  ];
  const anchorOrigin: [number, number, number] = [
    quantile(sxView, 0.5),
    quantile(syView, 0.5),
    quantile(szView, 0.02),
  ];

  const tileFiles: string[] = [];
  const children: Array<Record<string, unknown>> = [];
  let maxLeafPoints = 0;

  for (let idx = 0; idx < partitions.length; idx++) {
    const part = partitions[idx];
    if (part.indices.length > maxLeafPoints) maxLeafPoints = part.indices.length;
    const { spzGzip, posMin, posMax } = sliceSpzRaw(parsed, part.indices, outputShDegree);
    const glb = buildGaussianTileGlb({
      spzGzip,
      numPoints: part.indices.length,
      shDegree: outputShDegree,
      posMin,
      posMax,
      nodeMatrix,
    });
    const relUri = `tiles/tile_${idx}.glb`;
    await writeFile(join(options.outputDir, relUri), glb);
    tileFiles.push(relUri);
    children.push({
      boundingVolume: { box: boundingBoxFromMinMax(part.tileMin, part.tileMax) },
      geometricError: 0,
      content: { uri: relUri },
    });
  }

  const base = options.rootTransform ?? IDENTITY_MAT4;
  const georeferenced = likelyEarthCentered(Math.hypot(base[12], base[13], base[14]))
    || (parsed.sourceFormat === 'glb' && likelyEarthCentered(Math.hypot(nodeMatrix[12], nodeMatrix[13], nodeMatrix[14])));
  let rootTransform = options.rootTransform;
  if (parsed.sourceOrigin && (options.preserveNative || georeferenced)) {
    // Keep high bits out of the SPZ payload and float32 vertex coordinates.
    const [x, y, z] = transformToTileZUp(...parsed.sourceOrigin, nodeMatrix);
    const matrix = [...base];
    for (let row = 0; row < 3; row++) matrix[12 + row] += base[row] * x + base[4 + row] * y + base[8 + row] * z;
    rootTransform = matrix as unknown as Mat4;
  }
  // The frontend recenters *after* root.transform. Core bounds stay in tile space
  // for camera framing, while the placement anchor must include the root matrix.
  if (rootTransform && !georeferenced && !options.preserveNative) {
    const [x,y,z] = anchorOrigin;
    for (let row = 0; row < 3; row++) {
      anchorOrigin[row] = rootTransform[row]*x + rootTransform[row+4]*y + rootTransform[row+8]*z + rootTransform[row+12];
    }
  }
  const diag = Math.hypot(rootMaxX - rootMinX, rootMaxY - rootMinY, rootMaxZ - rootMinZ);
  const rootGeometricError = Math.max(16, Math.round(diag * 0.25));

  const rootNodeBase = children.length === 1
    ? {
        boundingVolume: { box: boundingBoxFromMinMax([rootMinX, rootMinY, rootMinZ], [rootMaxX, rootMaxY, rootMaxZ]) },
        geometricError: 0,
        refine: 'ADD',
        content: children[0].content,
      }
    : {
        boundingVolume: { box: boundingBoxFromMinMax([rootMinX, rootMinY, rootMinZ], [rootMaxX, rootMaxY, rootMaxZ]) },
        geometricError: rootGeometricError,
        refine: 'ADD',
        children,
      };
  const rootNode = rootTransform ? { ...rootNodeBase, transform: [...rootTransform] } : rootNodeBase;

  const tileset = {
    asset: { version: '1.1', generator: 'CesiumEngineeringViewer-GaussianSplatTiler' },
    extensionsUsed: ['3DTILES_content_gltf'],
    extensionsRequired: ['3DTILES_content_gltf'],
    extensions: {
      '3DTILES_content_gltf': {
        extensionsUsed: ['KHR_gaussian_splatting', 'KHR_gaussian_splatting_compression_spz_2'],
        extensionsRequired: ['KHR_gaussian_splatting', 'KHR_gaussian_splatting_compression_spz_2'],
      },
    },
    geometricError: rootGeometricError,
    root: rootNode,
  };

  const tilesetPath = join(options.outputDir, 'tileset.json');
  await writeFile(tilesetPath, JSON.stringify(tileset, null, 2), 'utf8');

  return {
    tilesetPath,
    tileFiles,
    stats: {
      totalPoints: parsed.numPoints,
      tileCount: partitions.length,
      sourceShDegree: parsed.shDegree,
      outputShDegree,
      maxPointsPerTile: maxLeafPoints,
      estimatedMaxTileWasmMB: Math.round(estimateSpzWasmBytes(maxLeafPoints, outputShDegree) / (1024 * 1024)),
      sourceFormat: parsed.sourceFormat,
      sourceBytes: parsed.raw.length,
      localBounds: [rootMinX, rootMinY, rootMinZ, rootMaxX, rootMaxY, rootMaxZ],
      coreBounds,
      anchorOrigin,
      georeferenced,
      preserveNative: options.preserveNative || undefined,
      sourceOrigin: parsed.sourceOrigin,
      positionStep: invScale,
    },
  };
}
