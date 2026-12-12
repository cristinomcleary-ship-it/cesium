import { createWriteStream, constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { Worker } from 'node:worker_threads';
import { managementActor, revalidateManagementActor } from './management/actorContext.ts';
import { assertSameOrigin, boundedJson, HttpBoundaryError, privateJson } from './httpBoundary.ts';
import {
  estimateSpzWasmBytes,
  IDENTITY_MAT4,
  likelyEarthCentered,
  type TilingOptions,
  type TilingResult,
  type Mat4,
} from './gaussianSplatTiler.ts';
import type { PhotogrammetryTransform } from '../src/photogrammetryTransform.ts';
import {
  defaultGaussianSplatTransform,
  GAUSSIAN_SPLAT_LIMITS,
  type GaussianSplatListResponse,
  type GaussianSplatPlacementMode,
  type GaussianSplatRecord,
  type GaussianSplatTransform,
  type GaussianSplatUpAxis,
} from '../src/gaussianSplats/types.ts';

type Options = {
  storageRoot: string;
  requireActor?: boolean;
  tileTimeoutMs?: number;
};

const VALID_ID = /^[a-zA-Z0-9_-]{8,80}$/;
const SUPPORTED_EXTENSIONS = new Set(['glb', 'spz', 'ply', 'splat']);
const MIME_BY_EXT: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.spz': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return Boolean(rel) && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

function sanitizeName(name: string, fallback = '高斯泼溅模型'): string {
  const cleaned = name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, GAUSSIAN_SPLAT_LIMITS.maxNameLength);
  return cleaned || fallback;
}

function parseOptionalShDegree(value: unknown): 0 | 1 | 2 | 3 | undefined {
  if (value === undefined || value === null || value === '' || value === 'auto') return undefined;
  const num = Number(value);
  if (num === 0 || num === 1 || num === 2 || num === 3) return num;
  throw new HttpBoundaryError(400, '球谐阶数参数无效（仅支持 auto、0、1、2、3）');
}

function parseUpAxis(value: unknown): GaussianSplatUpAxis {
  if (value === undefined || value === null || value === '') return 'source';
  if (value === 'source' || value === 'z-up' || value === 'y-up' || value === 'y-down') return value;
  throw new HttpBoundaryError(400, '坐标系朝向参数无效');
}

function parsePlacementMode(value: unknown, fallback: GaussianSplatPlacementMode): GaussianSplatPlacementMode {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === 'mapPick' || value === 'customGeo' || value === 'native') return value;
  throw new HttpBoundaryError(400, '放置模式参数无效');
}

function parseMaxPoints(value: unknown): number {
  if (value === undefined || value === null || value === '') return GAUSSIAN_SPLAT_LIMITS.defaultTargetPointsPerTile;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 20_000 || num > 1_500_000) {
    throw new HttpBoundaryError(400, '单瓦片目标点数必须在 20,000 到 1,500,000 之间');
  }
  return Math.round(num);
}

function normalizeTransform(input: unknown, base: GaussianSplatTransform): GaussianSplatTransform {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  const raw = input as Record<string, unknown>;
  const pick = (key: keyof GaussianSplatTransform, min: number, max: number): number => {
    if (raw[key] === undefined) return base[key];
    const value = Number(raw[key]);
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new HttpBoundaryError(400, `变换参数 ${key} 无效`);
    }
    return value;
  };
  return {
    longitude: pick('longitude', -180, 180),
    latitude: pick('latitude', -90, 90),
    height: pick('height', -50_000, 500_000),
    east: pick('east', -1_000_000, 1_000_000),
    north: pick('north', -1_000_000, 1_000_000),
    up: pick('up', -100_000, 100_000),
    heading: pick('heading', -3600, 3600),
    pitch: pick('pitch', -360, 360),
    roll: pick('roll', -360, 360),
    scale: pick('scale', 0.0001, 10_000),
  };
}

function normalizeSavedMatrix(input: unknown): number[] {
  if (!Array.isArray(input) || input.length !== 16 || !input.every(v => typeof v === 'number' && Number.isFinite(v))) {
    throw new HttpBoundaryError(400, '位置矩阵必须包含 16 个有限数值');
  }
  if (Math.abs(input[3]) > 1e-12 || Math.abs(input[7]) > 1e-12 || Math.abs(input[11]) > 1e-12 || Math.abs(input[15] - 1) > 1e-12) {
    throw new HttpBoundaryError(400, '位置矩阵最后一行无效');
  }
  return [...input];
}

function normalizePhotogrammetryEditor(input: unknown): PhotogrammetryTransform {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpBoundaryError(400, '位置调整基线参数无效');
  }
  const v = input as Partial<PhotogrammetryTransform>;
  const tuple = (arr: unknown, len: number): arr is number[] =>
    Array.isArray(arr) && arr.length === len && arr.every(n => typeof n === 'number' && Number.isFinite(n));
  if (
    v.version !== 1 ||
    !tuple(v.originalMatrix, 16) ||
    !tuple(v.origin, 3) ||
    !tuple(v.pivot, 3) ||
    ![v.east, v.north, v.up, v.heading].every(n => typeof n === 'number' && Number.isFinite(n))
  ) {
    throw new HttpBoundaryError(400, '位置调整基线参数不完整或无效');
  }
  return {
    version: 1,
    originalMatrix: [...v.originalMatrix],
    origin: [...v.origin],
    pivot: [...v.pivot],
    east: v.east!,
    north: v.north!,
    up: v.up!,
    heading: v.heading!,
  };
}

async function atomicWriteJson(filePath: string, value: unknown, beforeCommit: () => void): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.pending`;
  const handle = await open(temp, 'wx');
  try {
    try {
      await handle.writeFile(JSON.stringify(value, null, 2), 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    beforeCommit();
    await rename(temp, filePath);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function receiveUploadToFile(request: IncomingMessage, destination: string): Promise<number> {
  let received = 0;
  const declared = request.headers['content-length'];
  if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > GAUSSIAN_SPLAT_LIMITS.maxUploadBytes)) {
    throw new HttpBoundaryError(413, '上传文件超过 2GB 限制');
  }
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > GAUSSIAN_SPLAT_LIMITS.maxUploadBytes) {
        callback(new HttpBoundaryError(413, '上传文件超过 2GB 限制'));
      } else {
        callback(null, chunk);
      }
    },
  });
  await pipeline(request, limiter, createWriteStream(destination, { flags: 'wx' }));
  if (received === 0) throw new HttpBoundaryError(400, '上传的文件为空');
  return received;
}

function decodeRelativeSegments(encoded: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    throw new HttpBoundaryError(400, '文件路径编码无效');
  }
  if (!decoded || /[\x00-\x1f\x7f:]/.test(decoded) || decoded.split(/[\\/]/).some(part => !part || part === '.' || part === '..')) {
    throw new HttpBoundaryError(404, '文件不存在');
  }
  return decoded.replaceAll('\\', '/');
}

function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out as unknown as Mat4;
}

function asMat4(value: unknown): Mat4 | undefined {
  if (!Array.isArray(value) || value.length !== 16 || !value.every(n => typeof n === 'number' && Number.isFinite(n))) {
    return undefined;
  }
  return [...value] as unknown as Mat4;
}

type TilesetGlbRef = { uri: string; transform: Mat4 };

function relativeTilePath(uri: string) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(uri)) return undefined;
  try { return decodeURIComponent(uri); } catch { return uri; }
}

function collectTilesetGlbRefs(node: unknown, parentTransform: Mat4, out: TilesetGlbRef[]): void {
  if (!node || typeof node !== 'object') return;
  const item = node as {
    transform?: unknown;
    content?: { uri?: string; url?: string };
    contents?: Array<{ uri?: string; url?: string }>;
    children?: unknown[];
  };
  const local = asMat4(item.transform);
  const current = local ? multiplyMat4(parentTransform, local) : parentTransform;
  const contents = [item.content, ...(Array.isArray(item.contents) ? item.contents : [])];
  for (const content of contents) {
    const uri = content?.uri ?? content?.url;
    if (typeof uri === 'string' && /\.glb(?:[?#]|$)/i.test(uri)) {
      out.push({ uri: uri.split(/[?#]/, 1)[0].replaceAll('\\', '/'), transform: current });
    }
  }
  if (Array.isArray(item.children)) {
    for (const child of item.children) collectTilesetGlbRefs(child, current, out);
  }
}

async function detectCompanionTransform(glbPath: string): Promise<Mat4 | undefined> {
  // CC writes tileset.json next to the "0" directory, not next to "0/0.glb".
  // Never borrow the transform of another tile just because its basename matches.
  const actual = await realpath(glbPath);
  const folder = dirname(actual);
  for (const root of new Set([folder, dirname(folder)])) {
    const candidate = join(root, 'tileset.json');
    let doc: { root?: unknown };
    try {
      const info = await lstat(candidate);
      if (!info.isFile() || info.size > 16 * 1024 * 1024) continue;
      doc = JSON.parse((await readFile(candidate, 'utf8')).replace(/^\uFEFF/, ''));
    } catch { continue; }
    if (!doc?.root) continue;
    const refs: TilesetGlbRef[] = [];
    collectTilesetGlbRefs(doc.root, IDENTITY_MAT4, refs);
    const matches = refs.filter(ref => {
      const path = relativeTilePath(ref.uri);
      if (!path || isAbsolute(path) || path.split(/[\\/]/).includes('..')) return false;
      const target = resolve(root, path);
      return inside(root, target) && relative(actual, target) === '';
    });
    if (matches.length > 1) throw new HttpBoundaryError(400, '该 GLB 对应多个放置位置，请直接加载配套的 tileset.json。');
    if (matches.length === 1) return matches[0].transform;
  }
  return undefined;
}

function uploadedCcTransform(header: string | string[] | undefined, extension: string): Mat4 | undefined {
  if (header === undefined) return undefined;
  const invalid = new HttpBoundaryError(400, 'CC 地理配准矩阵无效，请核对 tileset.json 与 GLB 是否配套。');
  if (extension !== 'glb' || typeof header !== 'string' || header.length > 1024) throw invalid;
  let matrix: Mat4 | undefined;
  try { matrix = asMat4(JSON.parse(header)); } catch { throw invalid; }
  if (!matrix || !isEarthTransform(matrix)) throw invalid;
  return matrix;
}

function isEarthTransform(m: Mat4): boolean {
  const determinant = m[0]*(m[5]*m[10]-m[9]*m[6]) - m[4]*(m[1]*m[10]-m[9]*m[2]) + m[8]*(m[1]*m[6]-m[5]*m[2]);
  return m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1
    && Number.isFinite(determinant) && Math.abs(determinant) > 1e-12
    && likelyEarthCentered(Math.hypot(m[12], m[13], m[14]));
}

async function inspectGlbHeader(source: string): Promise<number> {
  const handle = await open(source, 'r');
  try {
    const header = Buffer.alloc(20);
    if ((await handle.read(header, 0, 20, 0)).bytesRead < 20 || header.toString('ascii', 0, 4) !== 'glTF') return 0;
    const length = header.readUInt32LE(12);
    if (length > 32 * 1024 * 1024) throw new HttpBoundaryError(413, 'GLB 描述块过大，无法安全检查');
    const glb = Buffer.alloc(20 + length);
    header.copy(glb);
    if ((await handle.read(glb, 20, length, 20)).bytesRead !== length) throw new HttpBoundaryError(422, 'GLB 描述块不完整');
    return inspectGlbSpzWasmBytes(glb);
  } finally {
    await handle.close();
  }
}

async function tileInWorker(source: string, extension: string, bytes: number, options: TilingOptions, signal: AbortSignal,
  timeoutMs = 30 * 60 * 1000) {
  signal.throwIfAborted();
  const entry = process.env.CESIUM_MODEL_CONVERTER_ROOT
    ? join(process.env.CESIUM_MODEL_CONVERTER_ROOT, 'server', 'gaussianSplatWorker.mjs')
    : new URL('./gaussianSplatWorker.mjs', import.meta.url);
  const worker = new Worker(entry, {
    workerData: { source, extension, bytes, options, limit: GAUSSIAN_SPLAT_LIMITS.maxUploadBytes },
    execArgv: ['--experimental-strip-types', '--no-warnings'],
  });
  let cancel: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<TilingResult['stats']>((resolve, reject) => {
      timer = setTimeout(() => reject(new HttpBoundaryError(504, '高斯切片超时，请分区导入后重试')), timeoutMs);
      cancel = () => reject(new HttpBoundaryError(499, '高斯导入已取消'));
      signal.addEventListener('abort', cancel, { once: true });
      worker.once('message', result => result.stats ? resolve(result.stats) : reject(new HttpBoundaryError(422, result.error)));
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('高斯切片进程意外退出')));
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    await worker.terminate();
  }
}

function inspectGlbSpzWasmBytes(glb: Buffer): number {
  try {
    if (glb.length < 20 || glb.toString('ascii', 0, 4) !== 'glTF') return 0;
    const jsonLen = glb.readUInt32LE(12);
    const gltf = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8')) as {
      accessors?: Array<{ count?: number }>;
      meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number> }> }>;
    };
    const attrs = gltf.meshes?.[0]?.primitives?.[0]?.attributes;
    if (!attrs || typeof attrs.POSITION !== 'number') return 0;
    const numPoints = gltf.accessors?.[attrs.POSITION]?.count ?? 0;
    let shDegree = 0;
    for (const key of Object.keys(attrs)) {
      const m = /SH_DEGREE_(\d+)_COEF_/.exec(key);
      if (m) shDegree = Math.max(shDegree, Number.parseInt(m[1], 10));
    }
    return estimateSpzWasmBytes(numPoints, shDegree);
  } catch {
    return 0;
  }
}

function inspectTilesetDocument(doc: Record<string, unknown>): {
  hasGaussianExt: boolean;
  georeferenced: boolean;
  anchorOrigin?: [number, number, number];
  tileCount: number;
} {
  const ext = (doc.extensions as Record<string, unknown> | undefined)?.['3DTILES_content_gltf'] as
    | { extensionsRequired?: unknown; extensionsUsed?: unknown }
    | undefined;
  const required = Array.isArray(ext?.extensionsRequired) ? ext.extensionsRequired : [];
  const hasGaussianExt = required.includes('KHR_gaussian_splatting')
    && required.includes('KHR_gaussian_splatting_compression_spz_2');

  const root = doc.root as Record<string, unknown> | undefined;
  const transform = Array.isArray(root?.transform) ? root.transform : undefined;
  const box = (root?.boundingVolume as { box?: number[] } | undefined)?.box;
  const sphere = (root?.boundingVolume as { sphere?: number[] } | undefined)?.sphere;
  const region = (root?.boundingVolume as { region?: number[] } | undefined)?.region;
  let centerDist = 0;
  if (Array.isArray(transform) && transform.length === 16) {
    centerDist = Math.hypot(Number(transform[12]) || 0, Number(transform[13]) || 0, Number(transform[14]) || 0);
  } else if (Array.isArray(box) && box.length === 12) {
    centerDist = Math.hypot(box[0], box[1], box[2]);
  } else if (Array.isArray(sphere) && sphere.length === 4) {
    centerDist = Math.hypot(sphere[0], sphere[1], sphere[2]);
  }
  const georeferenced = Boolean(region?.length === 6 && region.every(Number.isFinite)) || likelyEarthCentered(centerDist);
  let anchorOrigin: [number, number, number] | undefined;
  if (!georeferenced && centerDist > 2048) {
    const [x, y, z] = box ?? sphere ?? [0, 0, 0];
    const matrix = asMat4(transform) ?? IDENTITY_MAT4;
    anchorOrigin = [0, 0, 0];
    for (let row = 0; row < 3; row++) {
      anchorOrigin[row] = matrix[row]*x + matrix[row+4]*y + matrix[row+8]*z + matrix[row+12];
    }
  }

  let tileCount = 0;
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const item = node as { content?: unknown; contents?: unknown[]; children?: unknown[] };
    if (item.content) tileCount += 1;
    if (Array.isArray(item.contents)) tileCount += item.contents.length;
    if (Array.isArray(item.children)) for (const child of item.children) walk(child);
  };
  walk(root);

  return { hasGaussianExt, georeferenced, anchorOrigin, tileCount: Math.max(1, tileCount) };
}

/** Independent Gaussian Splatting middleware. Never modifies existing project-data/records or management.sqlite. */
export function createGaussianSplatsMiddleware(options: Options) {
  const root = join(resolve(options.storageRoot), 'gaussian-splats');
  const indexPath = join(root, 'records.json');
  const datasetsRoot = join(root, 'datasets');
  let queue: Promise<unknown> = Promise.resolve();
  let stage: 'idle' | 'uploading' | 'tiling' | 'saving' = 'idle';
  const busy = () => stage !== 'idle';

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.catch(() => undefined).then(task);
    queue = run;
    return run;
  }

  async function readIndex(): Promise<GaussianSplatListResponse> {
    try {
      const content = await readFile(indexPath, 'utf8');
      const parsed = JSON.parse(content) as Partial<GaussianSplatListResponse>;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.records)) {
        throw new Error('不支持的索引格式');
      }
      const seen = new Set<string>();
      for (const item of parsed.records) {
        if (item?.version !== 1 || typeof item.id !== 'string' || !VALID_ID.test(item.id) || seen.has(item.id)
            || !['upload', 'local-tileset', 'remote-tileset'].includes(item.sourceKind)
            || typeof item.tilesetUrl !== 'string' || !item.stats || !item.transform || !Number.isFinite(Date.parse(item.updatedAt))) {
          throw new Error('高斯泼溅记录不完整');
        }
        seen.add(item.id);
      }
      return { ...parsed, version: 1, records: parsed.records };
    } catch (error) {
      if (isMissing(error)) return { version: 1, records: [] };
      throw new HttpBoundaryError(422, '高斯泼溅索引文件无法读取或版本不兼容，原数据已保留');
    }
  }

  // Share the in-flight read between tile requests, never across a queued mutation.
  let pendingRead: { barrier: Promise<unknown>; result: Promise<GaussianSplatListResponse> } | undefined;
  function currentIndex() {
    if (pendingRead?.barrier === queue) return pendingRead.result;
    const result = queue.catch(() => undefined).then(readIndex).finally(() => {
      if (pendingRead?.result === result) pendingRead = undefined;
    });
    pendingRead = { barrier: queue, result };
    return result;
  }

  function authorize(request: IncomingMessage, optionsAuth: { write?: boolean; localFilesystem?: boolean } = {}): void {
    const actor = managementActor(request);
    if (!actor) {
      if (options.requireActor) throw new HttpBoundaryError(401, '请先登录');
      return;
    }
    if (optionsAuth.write && !actor.permissions.includes('resource')) {
      throw new HttpBoundaryError(403, '当前账户没有模型资源修改权限');
    }
    if (actor.taskIds !== undefined || !actor.permissions.includes('models')) {
      throw new HttpBoundaryError(403, '当前账户没有模型资源访问权限');
    }
    if (optionsAuth.localFilesystem && !actor.permissions.includes('admin')) {
      throw new HttpBoundaryError(403, '读取本机目录路径需要管理员权限；请改用文件上传');
    }
  }

  async function ingestSingleFile(params: {
    source: string;
    bytes: number;
    signal: AbortSignal;
    writeIndex: (doc: GaussianSplatListResponse) => Promise<void>;
    originalName: string;
    extension: string;
    shDegree?: 0 | 1 | 2 | 3;
    upAxis: GaussianSplatUpAxis;
    maxPoints: number;
    rootTransform?: Mat4;
    placementMode?: GaussianSplatPlacementMode;
    transform?: Partial<GaussianSplatTransform>;
  }): Promise<GaussianSplatRecord> {
    params.signal.throwIfAborted();
    const id = `gs_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
    const datasetDir = join(datasetsRoot, id);
    await mkdir(datasetsRoot, { recursive: true });
    await mkdir(datasetDir);
    try {
      stage = 'tiling';
      // The CC node matrix contains a translation as well as the glTF up-axis rotation.
      // Replacing it with a bare axis preset moves every splat relative to the surveyed origin.
      const upAxis = params.extension === 'glb' && params.rootTransform && isEarthTransform(params.rootTransform)
        ? 'source' : params.upAxis;
      const stats = await tileInWorker(params.source, params.extension, params.bytes, {
        outputDir: datasetDir,
        maxShDegree: params.shDegree,
        maxPointsPerTile: params.maxPoints,
        maxTileWasmBytes: GAUSSIAN_SPLAT_LIMITS.maxTileWasmBytes,
        upAxis,
        rootTransform: params.rootTransform,
        preserveNative: params.placementMode === 'native',
      }, params.signal, options.tileTimeoutMs);
      stage = 'saving';
      const now = new Date().toISOString();
      const record: GaussianSplatRecord = {
        version: 1,
        id,
        name: sanitizeName(params.originalName.replace(/\.[^.]+$/, ''), '高斯泼溅模型'),
        sourceKind: 'upload',
        tilesetUrl: `/__gaussian-splats/files/${id}/tileset.json`,
        visible: true,
        placementMode: stats.georeferenced ? 'native' : params.placementMode ?? 'mapPick',
        upAxis,
        maximumScreenSpaceError: GAUSSIAN_SPLAT_LIMITS.defaultSse,
        transform: normalizeTransform(params.transform, defaultGaussianSplatTransform()),
        stats: { ...stats, sourceBytes: params.bytes },
        createdAt: now,
        updatedAt: now,
      };

      await serialize(async () => {
        const doc = await readIndex();
        if (doc.records.length >= GAUSSIAN_SPLAT_LIMITS.maxRecordCount) {
          throw new HttpBoundaryError(400, `高斯泼溅记录已达上限（${GAUSSIAN_SPLAT_LIMITS.maxRecordCount}）`);
        }
        doc.records.push(record);
        await params.writeIndex(doc);
      });

      return record;
    } catch (error) {
      // This invocation exclusively created the directory. Never touch mounted datasets.
      await rm(datasetDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
      throw error;
    }
  }

  async function serveStaticFile(filePath: string, rootDir: string, method: string, response: ServerResponse): Promise<void> {
    if (!inside(rootDir, filePath)) throw new HttpBoundaryError(404, '文件不存在');
    const actual = await realpath(filePath);
    if (!inside(rootDir, actual)) throw new HttpBoundaryError(404, '文件不存在');
    const handle = await open(actual, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new HttpBoundaryError(404, '文件不存在');
      response.statusCode = 200;
      response.setHeader('Content-Type', MIME_BY_EXT[extname(actual).toLowerCase()] ?? 'application/octet-stream');
      response.setHeader('Content-Length', info.size);
      response.setHeader('Cache-Control', 'private, no-store');
      response.setHeader('Vary', 'Cookie');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (method === 'HEAD') {
        response.end();
        return;
      }
      await pipeline(handle.createReadStream({ autoClose: false }), response);
    } finally {
      await handle.close();
    }
  }

  async function middleware(request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> {
    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      return next();
    }
    if (!/^\/__gaussian-splats(?:\/|$)/.test(url.pathname)) return next();

    try {
      assertSameOrigin(request);
      const method = request.method ?? 'GET';
      const original = managementActor(request);
      const expectedActor = request.headers['x-cesium-expected-actor'];
      if (expectedActor !== undefined && (!original || expectedActor !== encodeURIComponent(original.id))) {
        throw new HttpBoundaryError(403, '账户已切换，请刷新页面');
      }
      const controller = new AbortController();
      response.once('close', () => { if (!response.writableFinished) controller.abort(); });
      const signal = controller.signal;
      const check = (write = false) => {
        signal.throwIfAborted();
        if (original) {
          let actor;
          try { actor = revalidateManagementActor(request); } catch { throw new HttpBoundaryError(403, '登录状态已变化'); }
          if ((!actor && options.requireActor) || (actor && (actor.id !== original.id || actor.authMode !== original.authMode))) {
            throw new HttpBoundaryError(403, '登录状态已变化');
          }
        }
        authorize(request, { write, localFilesystem: url.pathname === '/__gaussian-splats/import-local' });
      };
      const writeIndex = (doc: GaussianSplatListResponse) => atomicWriteJson(indexPath, doc, () => check(true));
      const match = (item: GaussianSplatRecord) => {
        const expected = request.headers['if-match'];
        if (expected !== undefined && expected !== `"${item.updatedAt}"`) {
          throw new HttpBoundaryError(409, '高斯资料已更新，请刷新后重试');
        }
      };
      const publicRecord = (record: GaussianSplatRecord) =>
        managementActor(request)?.permissions.includes('admin') === false ? { ...record, localPath: undefined } : record;

      // GET /__gaussian-splats/status
      if (url.pathname === '/__gaussian-splats/status' && method === 'GET') {
        authorize(request);
        return privateJson(response, 200, {
          ok: true,
          busy: busy(),
          stage,
          formats: ['glb', 'spz', 'ply', 'splat', 'tileset.json'],
          maxUploadBytes: GAUSSIAN_SPLAT_LIMITS.maxUploadBytes,
          wasmSafeTileBudgetMB: Math.round(GAUSSIAN_SPLAT_LIMITS.maxTileWasmBytes / (1024 * 1024)),
        });
      }

      // GET /__gaussian-splats/records
      if (url.pathname === '/__gaussian-splats/records' && method === 'GET') {
        authorize(request);
        const doc = await currentIndex();
        check();
        return privateJson(response, 200, { ...doc, records: doc.records.map(publicRecord) });
      }

      // POST /__gaussian-splats/import (upload .glb / .spz / .ply / .splat)
      if (url.pathname === '/__gaussian-splats/import' && method === 'POST') {
        authorize(request, { write: true });
        if (request.headers['x-cesium-library'] !== '1') {
          throw new HttpBoundaryError(403, '缺少同源业务请求标识');
        }
        if (busy()) throw new HttpBoundaryError(429, '当前已有高斯泼溅切片任务正在执行，请稍候');
        const originalName = sanitizeName(url.searchParams.get('name') ?? 'splat.glb', 'splat.glb');
        const extension = extname(originalName).toLowerCase().replace(/^\./, '');
        if (!SUPPORTED_EXTENSIONS.has(extension)) {
          throw new HttpBoundaryError(400, '仅支持上传 .glb（3DGS）、.spz、.ply 和 .splat 文件');
        }
        const shDegree = parseOptionalShDegree(url.searchParams.get('shDegree'));
        const upAxis = parseUpAxis(url.searchParams.get('upAxis'));
        const maxPoints = parseMaxPoints(url.searchParams.get('maxPoints'));
        const rootTransform = uploadedCcTransform(request.headers['x-cesium-cc-transform'], extension);

        const tempDir = join(root, '.tmp');
        const tempFile = join(tempDir, `${randomUUID()}.${extension}`);
        stage = 'uploading';
        try {
          await mkdir(tempDir, { recursive: true });
          const bytes = await receiveUploadToFile(request, tempFile);
          check(true);
          const record = await ingestSingleFile({
            source: tempFile, bytes, signal, writeIndex,
            placementMode: parsePlacementMode(url.searchParams.get('placementMode'), 'mapPick'),
            originalName,
            extension,
            rootTransform,
            shDegree,
            upAxis,
            maxPoints,
          });
          return privateJson(response, 200, { ok: true, record });
        } finally {
          stage = 'idle';
          await rm(tempFile, { force: true }).catch(() => undefined);
        }
      }

      // POST /__gaussian-splats/import-local (local file OR local 3DGS tileset.json directory)
      if (url.pathname === '/__gaussian-splats/import-local' && method === 'POST') {
        authorize(request, { write: true, localFilesystem: true });
        if (request.headers['x-cesium-library'] !== '1') {
          throw new HttpBoundaryError(403, '缺少同源业务请求标识');
        }
        const body = await boundedJson(request, 65_536) as Record<string, unknown>;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new HttpBoundaryError(400, '请求参数无效');
        }
        const rawPath = typeof body.path === 'string' ? body.path.trim().replace(/^['"]|['"]$/g, '') : '';
        if (!rawPath || !isAbsolute(rawPath) || /[\x00-\x1f]/.test(rawPath)) {
          throw new HttpBoundaryError(400, '请提供有效的本机绝对路径');
        }
        const targetPath = resolve(rawPath);
        let targetStat;
        try {
          targetStat = await lstat(targetPath);
        } catch {
          throw new HttpBoundaryError(404, '指定的本机文件或目录不存在');
        }
        if (targetStat.isSymbolicLink()) {
          throw new HttpBoundaryError(400, '不支持符号链接路径，请提供实际路径');
        }

        // Case 1: Single file (.glb / .spz / .ply / .splat) on disk -> tile directly without browser upload!
        if (targetStat.isFile() && extname(targetPath).toLowerCase() !== '.json') {
          const ext = extname(targetPath).toLowerCase().replace(/^\./, '');
          if (!SUPPORTED_EXTENSIONS.has(ext)) {
            throw new HttpBoundaryError(400, '本机文件仅支持 .glb、.spz、.ply、.splat 或 tileset.json');
          }
          if (targetStat.size > GAUSSIAN_SPLAT_LIMITS.maxUploadBytes) {
            throw new HttpBoundaryError(413, '文件超过 2GB 处理限制');
          }
          if (busy()) throw new HttpBoundaryError(429, '当前已有高斯泼溅切片任务正在执行，请稍候');
          const shDegree = parseOptionalShDegree(body.shDegree);
          const upAxis = parseUpAxis(body.upAxis);
          const maxPoints = parseMaxPoints(body.maxPoints);
          stage = 'tiling';
          try {
            const companionTransform = ext === 'glb' ? await detectCompanionTransform(targetPath) : undefined;
            const record = await ingestSingleFile({
              source: targetPath, bytes: targetStat.size, signal, writeIndex,
              placementMode: parsePlacementMode(body.placementMode, 'mapPick'),
              originalName: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : basename(targetPath),
              extension: ext,
              shDegree,
              upAxis,
              maxPoints,
              rootTransform: companionTransform,
            });
            return privateJson(response, 200, {
              ok: true,
              record,
              warning: companionTransform && record.stats.georeferenced ? '已按配套 tileset.json 的地理坐标和 GLB 原始朝向定位。' : undefined,
            });
          } finally {
            stage = 'idle';
          }
        }

        // Case 2: Local 3D Tiles directory or tileset.json file
        const entryFile = targetStat.isFile() ? targetPath : join(targetPath, 'tileset.json');
        const mountRoot = dirname(entryFile);
        let tilesetRaw: string;
        try {
          tilesetRaw = await readFile(entryFile, 'utf8');
        } catch {
          throw new HttpBoundaryError(400, '目录中未找到 tileset.json；如果是单个 .glb/.spz/.ply/.splat 文件，请直接填写文件完整路径或上传');
        }
        let tilesetDoc: Record<string, unknown>;
        try {
          tilesetDoc = JSON.parse(tilesetRaw) as Record<string, unknown>;
        } catch {
          throw new HttpBoundaryError(400, 'tileset.json 不是有效的 JSON');
        }
        if (!tilesetDoc.asset || !tilesetDoc.root) {
          throw new HttpBoundaryError(400, 'tileset.json 缺少 asset 或 root 字段');
        }
        const canonicalRoot = await realpath(mountRoot);

        // If this tileset points to a single oversized SPZ GLB (> 1.4 GB WASM decode), automatically
        // slice it into safe tiles while preserving the exact original root.transform georeferencing!
        const glbRefs: TilesetGlbRef[] = [];
        collectTilesetGlbRefs(tilesetDoc.root, IDENTITY_MAT4, glbRefs);
        const relativeGlb = glbRefs.length === 1 ? relativeTilePath(glbRefs[0].uri) : undefined;
        if (relativeGlb) {
          const singleGlbPath = resolve(canonicalRoot, relativeGlb);
          if (inside(canonicalRoot, singleGlbPath)) {
            const actualGlb = await realpath(singleGlbPath);
            if (!inside(canonicalRoot, actualGlb)) throw new HttpBoundaryError(400, '瓦片超出挂载目录');
            if (await inspectGlbHeader(actualGlb) > 1.4 * 1024 * 1024 * 1024) {
              const { size } = await lstat(actualGlb);
              if (size > GAUSSIAN_SPLAT_LIMITS.maxUploadBytes) throw new HttpBoundaryError(413, '文件超过 2GB 处理限制');
              if (busy()) throw new HttpBoundaryError(429, '当前已有高斯泼溅切片任务正在执行，请稍候');
              const shDegree = parseOptionalShDegree(body.shDegree);
              const upAxis = parseUpAxis(body.upAxis);
              const maxPoints = parseMaxPoints(body.maxPoints);
              stage = 'tiling';
              try {
                const record = await ingestSingleFile({
                  source: actualGlb, bytes: size, signal, writeIndex,
                  placementMode: parsePlacementMode(body.placementMode, 'mapPick'),
                  originalName: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : basename(canonicalRoot),
                  extension: 'glb',
                  shDegree,
                  upAxis,
                  maxPoints,
                  rootTransform: glbRefs[0].transform,
                });
                return privateJson(response, 200, {
                  ok: true,
                  record,
                  warning: '检测到原 tileset.json 包含超大单瓦片 SPZ，已自动保留原地理坐标并切分为安全小瓦片。',
                });
              } finally {
                stage = 'idle';
              }
            }
          }
        }

        const inspected = inspectTilesetDocument(tilesetDoc);
        const entryRel = relative(canonicalRoot, await realpath(entryFile)).replaceAll('\\', '/');
        const id = `gs_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
        const now = new Date().toISOString();
        const record: GaussianSplatRecord = {
          version: 1,
          id,
          name: sanitizeName(typeof body.name === 'string' && body.name.trim() ? body.name.trim() : basename(canonicalRoot), '本地高斯泼溅'),
          sourceKind: 'local-tileset',
          tilesetUrl: `/__gaussian-splats/files/${id}/${entryRel.split('/').map(encodeURIComponent).join('/')}`,
          localPath: canonicalRoot,
          visible: true,
          placementMode: inspected.georeferenced ? 'native' : parsePlacementMode(body.placementMode, 'mapPick'),
          upAxis: 'source',
          maximumScreenSpaceError: GAUSSIAN_SPLAT_LIMITS.defaultSse,
          transform: defaultGaussianSplatTransform(),
          stats: {
            totalPoints: 0,
            tileCount: inspected.tileCount,
            sourceShDegree: 0,
            outputShDegree: 0,
            maxPointsPerTile: 0,
            estimatedMaxTileWasmMB: 0,
            sourceFormat: 'tileset',
            sourceBytes: Buffer.byteLength(tilesetRaw, 'utf8'),
            georeferenced: inspected.georeferenced,
            anchorOrigin: inspected.anchorOrigin,
            preserveNative: body.placementMode === 'native' || undefined,
          },
          createdAt: now,
          updatedAt: now,
        };
        await serialize(async () => {
          const doc = await readIndex();
          if (doc.records.length >= GAUSSIAN_SPLAT_LIMITS.maxRecordCount) {
            throw new HttpBoundaryError(400, `高斯泼溅记录已达上限（${GAUSSIAN_SPLAT_LIMITS.maxRecordCount}）`);
          }
          doc.records.push(record);
          await writeIndex(doc);
        });
        return privateJson(response, 200, {
          ok: true,
          record,
          warning: inspected.hasGaussianExt
            ? undefined
            : '提示：该 tileset.json 未显式声明 KHR_gaussian_splatting_compression_spz_2 扩展，服务端将在返回入口 JSON 时自动补全兼容声明。',
        });
      }

      // POST /__gaussian-splats/import-remote
      if (url.pathname === '/__gaussian-splats/import-remote' && method === 'POST') {
        authorize(request, { write: true });
        if (request.headers['x-cesium-library'] !== '1') {
          throw new HttpBoundaryError(403, '缺少同源业务请求标识');
        }
        const body = await boundedJson(request, 32_768) as Record<string, unknown>;
        const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(rawUrl);
        } catch {
          throw new HttpBoundaryError(400, '请输入有效的 http:// 或 https:// tileset.json 地址');
        }
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
          throw new HttpBoundaryError(400, '网络地址仅支持 http:// 或 https://');
        }
        const id = `gs_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
        const now = new Date().toISOString();
        const record: GaussianSplatRecord = {
          version: 1,
          id,
          name: sanitizeName(typeof body.name === 'string' && body.name.trim() ? body.name.trim() : basename(parsedUrl.pathname) || parsedUrl.host, '网络高斯泼溅'),
          sourceKind: 'remote-tileset',
          tilesetUrl: parsedUrl.href,
          remoteUrl: parsedUrl.href,
          visible: true,
          placementMode: parsePlacementMode(body.placementMode, 'native'),
          upAxis: 'source',
          maximumScreenSpaceError: GAUSSIAN_SPLAT_LIMITS.defaultSse,
          transform: normalizeTransform(body.transform, defaultGaussianSplatTransform()),
          stats: {
            totalPoints: 0,
            tileCount: 0,
            sourceShDegree: 0,
            outputShDegree: 0,
            maxPointsPerTile: 0,
            estimatedMaxTileWasmMB: 0,
            sourceFormat: 'tileset',
            sourceBytes: 0,
            georeferenced: true,
          },
          createdAt: now,
          updatedAt: now,
        };
        await serialize(async () => {
          const doc = await readIndex();
          if (doc.records.length >= GAUSSIAN_SPLAT_LIMITS.maxRecordCount) {
            throw new HttpBoundaryError(400, `高斯泼溅记录已达上限（${GAUSSIAN_SPLAT_LIMITS.maxRecordCount}）`);
          }
          doc.records.push(record);
          await writeIndex(doc);
        });
        return privateJson(response, 200, { ok: true, record });
      }

      // PATCH / DELETE /__gaussian-splats/records/:id
      const recordMatch = url.pathname.match(/^\/__gaussian-splats\/records\/([^/]+)$/);
      if (recordMatch) {
        const id = decodeURIComponent(recordMatch[1]);
        if (!VALID_ID.test(id)) throw new HttpBoundaryError(400, '记录编号无效');
        if (method === 'PATCH') {
          authorize(request, { write: true });
          if (request.headers['x-cesium-library'] !== '1') {
            throw new HttpBoundaryError(403, '缺少同源业务请求标识');
          }
          const patch = await boundedJson(request, 32_768) as Record<string, unknown>;
          if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            throw new HttpBoundaryError(400, '更新参数无效');
          }
          const updated = await serialize(async () => {
            const doc = await readIndex();
            const index = doc.records.findIndex(item => item.id === id);
            if (index < 0) throw new HttpBoundaryError(404, '高斯泼溅记录不存在');
            const current = doc.records[index];
            match(current);
            const nextRecord: GaussianSplatRecord = {
              ...current,
              name: typeof patch.name === 'string' ? sanitizeName(patch.name, current.name) : current.name,
              visible: typeof patch.visible === 'boolean' ? patch.visible : current.visible,
              placementMode: patch.placementMode !== undefined ? parsePlacementMode(patch.placementMode, current.placementMode) : current.placementMode,
              maximumScreenSpaceError: patch.maximumScreenSpaceError !== undefined
                ? (() => {
                    const sse = Number(patch.maximumScreenSpaceError);
                    if (!Number.isFinite(sse) || sse < 0.5 || sse > 64) throw new HttpBoundaryError(400, '细节误差必须在 0.5 到 64 之间');
                    return sse;
                  })()
                : current.maximumScreenSpaceError,
              transform: patch.transform !== undefined ? normalizeTransform(patch.transform, current.transform) : current.transform,
              matrix: patch.matrix !== undefined ? normalizeSavedMatrix(patch.matrix) : current.matrix,
              photogrammetryEditor: patch.photogrammetryEditor !== undefined
                ? normalizePhotogrammetryEditor(patch.photogrammetryEditor)
                : current.photogrammetryEditor,
              updatedAt: new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString(),
            };
            doc.records[index] = nextRecord;
            await writeIndex(doc);
            return nextRecord;
          });
          return privateJson(response, 200, { ok: true, record: publicRecord(updated) });
        }
        if (method === 'DELETE') {
          authorize(request, { write: true });
          if (request.headers['x-cesium-library'] !== '1') {
            throw new HttpBoundaryError(403, '缺少同源业务请求标识');
          }
          const removed = await serialize(async () => {
            const doc = await readIndex();
            const index = doc.records.findIndex(item => item.id === id);
            if (index < 0) throw new HttpBoundaryError(404, '高斯泼溅记录不存在');
            match(doc.records[index]);
            const [item] = doc.records.splice(index, 1);
            await writeIndex(doc);
            return item;
          });
          // Only delete server-owned sliced dataset directories; never delete user-mounted external folders.
          if (removed.sourceKind === 'upload') {
            const ownedDir = join(datasetsRoot, id);
            if (inside(datasetsRoot, ownedDir)) {
              await rm(ownedDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => undefined);
            }
          }
          return privateJson(response, 200, { ok: true });
        }
        response.setHeader('Allow', 'PATCH, DELETE');
        throw new HttpBoundaryError(405, '不支持此操作');
      }

      // GET / HEAD /__gaussian-splats/files/:id/*
      const fileMatch = url.pathname.match(/^\/__gaussian-splats\/files\/([^/]+)\/(.+)$/);
      if (fileMatch && (method === 'GET' || method === 'HEAD')) {
        authorize(request);
        const id = decodeURIComponent(fileMatch[1]);
        if (!VALID_ID.test(id)) throw new HttpBoundaryError(404, '文件不存在');
        const relPath = decodeRelativeSegments(fileMatch[2]);
        const doc = await currentIndex();
        check();
        const record = doc.records.find(item => item.id === id);
        if (!record) throw new HttpBoundaryError(404, '高斯泼溅记录不存在');

        const baseRoot = record.sourceKind === 'upload'
          ? join(datasetsRoot, id)
          : record.sourceKind === 'local-tileset' && record.localPath
            ? record.localPath
            : undefined;
        if (!baseRoot) throw new HttpBoundaryError(404, '文件不存在');
        const canonicalBase = await realpath(baseRoot);
        const target = resolve(canonicalBase, relPath);

        // For externally mounted local tileset.json, auto-ensure 3DTILES_content_gltf extension declaration if missing.
        if (record.sourceKind === 'local-tileset' && relPath.toLowerCase().endsWith('tileset.json') && method === 'GET') {
          if (!inside(canonicalBase, target)) throw new HttpBoundaryError(404, '文件不存在');
          const actual = await realpath(target);
          if (!inside(canonicalBase, actual)) throw new HttpBoundaryError(404, '文件不存在');
          const rawJson = await readFile(actual, 'utf8');
          try {
            const parsed = JSON.parse(rawJson) as Record<string, unknown>;
            const inspected = inspectTilesetDocument(parsed);
            if (!inspected.hasGaussianExt) {
              const extensionsUsed = new Set<string>(Array.isArray(parsed.extensionsUsed) ? parsed.extensionsUsed as string[] : []);
              const extensionsRequired = new Set<string>(Array.isArray(parsed.extensionsRequired) ? parsed.extensionsRequired as string[] : []);
              extensionsUsed.add('3DTILES_content_gltf');
              extensionsRequired.add('3DTILES_content_gltf');
              const extensions = (parsed.extensions && typeof parsed.extensions === 'object' ? { ...(parsed.extensions as Record<string, unknown>) } : {});
              const gltfExt = (extensions['3DTILES_content_gltf'] && typeof extensions['3DTILES_content_gltf'] === 'object'
                ? { ...(extensions['3DTILES_content_gltf'] as Record<string, unknown>) }
                : {});
              const gltfUsed = new Set<string>(Array.isArray(gltfExt.extensionsUsed) ? gltfExt.extensionsUsed as string[] : []);
              const gltfReq = new Set<string>(Array.isArray(gltfExt.extensionsRequired) ? gltfExt.extensionsRequired as string[] : []);
              gltfUsed.add('KHR_gaussian_splatting');
              gltfUsed.add('KHR_gaussian_splatting_compression_spz_2');
              gltfReq.add('KHR_gaussian_splatting');
              gltfReq.add('KHR_gaussian_splatting_compression_spz_2');
              gltfExt.extensionsUsed = [...gltfUsed];
              gltfExt.extensionsRequired = [...gltfReq];
              extensions['3DTILES_content_gltf'] = gltfExt;
              parsed.extensionsUsed = [...extensionsUsed];
              parsed.extensionsRequired = [...extensionsRequired];
              parsed.extensions = extensions;
              return privateJson(response, 200, parsed);
            }
          } catch {
            // Fall back to serving original bytes if JSON parse fails.
          }
        }

        await serveStaticFile(target, canonicalBase, method, response);
        return;
      }

      throw new HttpBoundaryError(404, '高斯泼溅接口不存在');
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const status = error instanceof HttpBoundaryError
        ? error.status
        : ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes((error as NodeJS.ErrnoException)?.code ?? '')
          ? 404
          : 500;
      privateJson(response, status, {
        ok: false,
        error: error instanceof Error ? error.message : '高斯泼溅服务处理失败',
      });
    }
  }

  return { middleware, root, datasetsRoot, estimateSpzWasmBytes };
}

export function gaussianSplatsPlugin(): Plugin {
  let root = process.cwd();
  const mount = (server: { middlewares: { use: (handler: ReturnType<typeof createGaussianSplatsMiddleware>['middleware']) => void } }) => {
    const storageRoot = process.env.CESIUM_DATA_DIR || join(root, 'project-data');
    server.middlewares.use(createGaussianSplatsMiddleware({ storageRoot, requireActor: true }).middleware);
  };
  return {
    name: 'gaussian-splats',
    configResolved(config) {
      root = config.root;
    },
    configureServer: mount,
    configurePreviewServer: mount,
  };
}
