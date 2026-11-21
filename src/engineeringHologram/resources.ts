import { classifyHologramGeometry } from './classification';
import { ENGINEERING_PROGRESS_API, type HologramResource } from '../constructionProgress/types';
import { createEngineeringModelBindings, parseEngineeringStructure, readGlbJson, type EngineeringCatalog, type EngineeringModelBindings, type EngineeringStructure } from '../engineeringComponents/catalog';
import { measureHologramGeometry, type HologramGeometry } from './measurements';

export type AvailableHologramUnit = { unitId: string; count: number; modelSha256: string; modelUrl: string; structureUrl: string };
export type HologramResourcesResponse = { resources: HologramResource[]; availableUnits: AvailableHologramUnit[] };
export type PreparedHologram = { bytes: ArrayBuffer; structure: EngineeringStructure; bindings: EngineeringModelBindings; geometry: HologramGeometry };
export class HologramRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'HologramRequestError'; }
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const vector = (value: unknown): boolean => Array.isArray(value) && value.length === 3 && value.every(number);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(string);
const unit = (value: unknown): boolean => ['m', 'cm', 'mm'].includes(String(value));
function validDisplay(value: unknown): boolean {
  return object(value) && ['overlay', 'exploded'].includes(String(value.mode)) && number(value.opacity) && value.opacity >= 0 && value.opacity <= 1
    && typeof value.wireframe === 'boolean' && vector(value.direction) && number(value.distance) && value.distance >= 0
    && ['whole', 'component'].includes(String(value.level)) && typeof value.visible === 'boolean'
    && (value.rotation === undefined || vector(value.rotation)) && (value.scale === undefined || number(value.scale) && value.scale > 0)
    && (value.step === undefined || Number.isSafeInteger(value.step) && Number(value.step) >= 0)
    && (value.hiddenComponentIds === undefined || strings(value.hiddenComponentIds));
}
function validAnnotation(value: unknown): boolean {
  if (!object(value) || !(value.displayValue === null || number(value.displayValue) && value.displayValue >= 0)
    || !unit(value.unit) || !vector(value.anchor) || !vector(value.offset) || typeof value.leader !== 'boolean' || typeof value.visible !== 'boolean'
    || value.leaderEnd !== undefined && !vector(value.leaderEnd) || value.deleted !== undefined && typeof value.deleted !== 'boolean') return false;
  const automatic = value.automatic, design = value.design;
  return (automatic === undefined || object(automatic) && number(automatic.value) && automatic.value >= 0 && unit(automatic.unit) && string(automatic.method) && string(automatic.geometryVersion))
    && (design === undefined || object(design) && number(design.value) && design.value >= 0 && unit(design.unit) && string(design.source) && typeof design.verified === 'boolean');
}
/** Validate successful envelopes before a controller can replace a revision or an annotation map entry. */
function validHologramResponse(path: string, projectId: string, body: unknown, result: unknown): boolean {
  if (!object(result)) return false;
  const request = object(body) ? body : {}, search = new URL(path, 'http://hologram.invalid'), scopeId = request.scopeId ?? search.searchParams.get('scopeId');
  const document = (value: unknown): value is Record<string, unknown> => object(value) && value.projectId === projectId && string(value.scopeId)
    && (!scopeId || value.scopeId === scopeId) && string(value.assetFingerprint) && (!request.assetFingerprint || value.assetFingerprint === request.assetFingerprint)
    && Number.isSafeInteger(value.revision) && Number(value.revision) >= 1 && string(value.updatedAt) && string(value.updatedBy);
  const resource = (value: unknown): boolean => document(value) && string(value.resourceId) && string(value.unitId) && strings(value.componentIds) && value.componentIds.length > 0
    && string(value.sourceModelRevision) && string(value.modelUrl) && string(value.structureUrl) && typeof value.modelSha256 === 'string' && /^[a-f0-9]{64}$/i.test(value.modelSha256)
    && typeof value.structureSha256 === 'string' && /^[a-f0-9]{64}$/i.test(value.structureSha256);
  const config = (value: unknown): boolean => document(value) && string(value.resourceId) && (!request.resourceId || value.resourceId === request.resourceId) && validDisplay(value.value);
  const annotation = (value: unknown): boolean => document(value) && string(value.annotationId) && string(value.componentId) && string(value.measurementKey)
    && (!request.componentId || value.componentId === request.componentId) && (!request.measurementKey || value.measurementKey === request.measurementKey) && validAnnotation(value.value);
  if (search.pathname === '/hologram/resources') return body === undefined
    ? Array.isArray(result.resources) && result.resources.every(resource) && Array.isArray(result.availableUnits) && result.availableUnits.every(value => object(value)
      && string(value.unitId) && Number.isSafeInteger(value.count) && Number(value.count) > 0 && string(value.modelSha256) && string(value.modelUrl) && string(value.structureUrl))
    : resource(result.resource) && (!request.unitId || (result.resource as Record<string, unknown>).unitId === request.unitId);
  if (search.pathname === '/hologram/config') return body === undefined && result.config === null || config(result.config);
  if (search.pathname === '/dimensions/annotations') return body === undefined ? Array.isArray(result.annotations) && result.annotations.every(annotation) : annotation(result.annotation);
  return true;
}
export async function hologramRequest<T>(path: string, projectId: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const url = new URL(ENGINEERING_PROGRESS_API + path, location.href); url.searchParams.set('projectId', projectId);
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', signal, cache: 'no-store',
    credentials: 'same-origin', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json', 'x-cesium-library': '1' }, body: JSON.stringify(body) }) });
  let result: unknown;
  try { result = await response.json(); } catch { signal.throwIfAborted(); throw new HologramRequestError(`全息服务返回无效响应（${response.status}）；当前记录未更新，请以相同内容重试。`, response.status); }
  if (!response.ok) { const error = object(result) ? result : {};
    throw new HologramRequestError(response.status === 409 ? '记录已被其他操作更新，请重新加载后保存。' : string(error.message) ? error.message : string(error.error) ? error.error : `全息服务请求失败（${response.status}）`, response.status); }
  if (!validHologramResponse(path, projectId, body, result)) throw new HologramRequestError(`全息服务返回不完整的文档（${response.status}）；当前记录未更新，请以相同内容重试。`, response.status);
  return result as T;
}
export function controlledHologramUrl(path: string, origin = location.origin): URL {
  const url = new URL(path, origin);
  if (url.origin !== origin || url.username || url.password || url.hash || !/^\/__engineering-components\//.test(url.pathname)
    || /%2f|%5c|%2e/i.test(url.pathname) || url.pathname.includes('\\')) throw new Error('全息资源必须来自已核验的本机工程资源接口。');
  return url;
}
export async function readVerifiedHologramAsset(path: string, sha256: string, signal: AbortSignal, limit = 64 * 1024 * 1024): Promise<ArrayBuffer> {
  if (!/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('全息资源缺少有效 SHA256。');
  const response = await fetch(controlledHologramUrl(path), { signal, cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new HologramRequestError(`读取全息资源失败（${response.status}）`, response.status);
  if (!response.body || Number(response.headers.get('content-length')) > limit) throw new Error('全息资源为空或超过读取预算。');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
    if (size > limit) { await reader.cancel(); throw new Error('全息资源超过读取预算。'); } chunks.push(part.value); } }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (digest !== sha256.toLowerCase()) throw new Error('全息资源校验失败，未显示任何替代模型。');
  signal.throwIfAborted(); return bytes.buffer;
}
/** Only a bounded number of verified, self-contained unit packages is retained. Never caches the full line. */
export class HologramResourceCache {
  private entries = new Map<string, { bytes: ArrayBuffer; structureBytes: ArrayBuffer }>();
  private size = 0;
  constructor(private maxEntries = 3, private maxBytes = 64 * 1024 * 1024) {}
  get retainedBytes(): number { return this.size; }
  clear(): void { this.entries.clear(); this.size = 0; }
  async load(resource: HologramResource, catalog: EngineeringCatalog, signal: AbortSignal): Promise<PreparedHologram> {
    if (catalog.fingerprint !== resource.assetFingerprint) throw new Error('全息资源与当前工程版本不一致。');
    const unit = catalog.unitAssets.get(resource.unitId);
    if (!unit || unit.sha256 !== resource.modelSha256) throw new Error('该单元不在已核验结构资源目录中。');
    const key = JSON.stringify([resource.projectId, resource.scopeId, resource.assetFingerprint, resource.unitId, resource.modelSha256, resource.structureSha256]);
    let entry = this.entries.get(key);
    if (!entry) {
      const [bytes, structureBytes] = await Promise.all([
        readVerifiedHologramAsset(resource.modelUrl, resource.modelSha256, signal, this.maxBytes),
        readVerifiedHologramAsset(resource.structureUrl, resource.structureSha256, signal, 2 * 1024 * 1024),
      ]);
      entry = { bytes, structureBytes };
    }
    signal.throwIfAborted();
    const structure = parseEngineeringStructure(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry.structureBytes)), catalog, resource.unitId);
    if (resource.componentIds.length !== structure.componentIds.length || resource.componentIds.some(id => !structure.componentIds.includes(id))) throw new Error('资源绑定成员与结构包不一致。');
    const raw = readGlbJson(entry.bytes), bindings = createEngineeringModelBindings(catalog, raw, { unitId: resource.unitId });
    const geometry = measureHologramGeometry(entry.bytes, raw, bindings, resource.assetFingerprint);
    classifyHologramGeometry(geometry, catalog, resource.assetFingerprint);
    if (!this.entries.has(key)) {
      const size = entry.bytes.byteLength + entry.structureBytes.byteLength;
      if (size <= this.maxBytes) { while (this.entries.size >= this.maxEntries || this.size + size > this.maxBytes) {
        const oldest = this.entries.keys().next().value!; const removed = this.entries.get(oldest)!;
        this.size -= removed.bytes.byteLength + removed.structureBytes.byteLength; this.entries.delete(oldest);
      } this.entries.set(key, entry); this.size += size; }
    } else { this.entries.delete(key); this.entries.set(key, entry); }
    return { bytes: entry.bytes, structure, bindings, geometry };
  }
}
