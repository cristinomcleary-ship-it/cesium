import { createRoadCoordinateFrame, type PlanningCadCoordinates, type PlanningCadFeature } from '../temporaryWorksCad.ts';
import { PIPELINE_LIMITS, type PipelineDraft, type PipelineListResponse, type PipelinePlan, type PipelinePoint, type PipelineReference, type PipelineSource } from './types.ts';

export const PIPELINE_PROJECT_ID = 'safety:project';
type RecordValue = Record<string, unknown>;
function fail(message: string): never { throw new Error(`地下管线：${message}`); }
function object(value: unknown, keys: readonly string[], optional: readonly string[] = []): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('记录格式无效');
  const allowed = new Set([...keys, ...optional]);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !allowed.has(key) || !Object.getOwnPropertyDescriptor(value, key)?.enumerable || !('value' in Object.getOwnPropertyDescriptor(value, key)!)) || keys.some(key => !Object.hasOwn(value, key))) return fail('记录含未知字段或缺少必要字段，原记录保留');
  return value as RecordValue;
}
function text(value: unknown, label: string, maximum = 160): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) fail(`${label}无效`);
}
function number(value: unknown, label: string, min = -Infinity, max = Infinity): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(`${label}超出有效范围`);
}
function integer(value: unknown, label: string, min: number): asserts value is number { number(value, label, min, Number.MAX_SAFE_INTEGER); if (!Number.isSafeInteger(value)) fail(`${label}必须为整数`); }
function date(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('记录时间无效');
}
export function assertPipelineProject(projectId: unknown): asserts projectId is string { if (projectId !== PIPELINE_PROJECT_ID) fail('当前仅支持已关联模型的工程项目'); }
export function assertPipelineId(value: unknown): asserts value is string { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) fail('管线编号无效'); }
function point(value: unknown): PipelinePoint {
  const p = object(value, ['longitude', 'latitude', 'height']);
  number(p.longitude, '经度', -180, 180); number(p.latitude, '纬度', -89.999999, 89.999999); number(p.height, '椭球高', -100000, 100000);
  return { longitude: p.longitude, latitude: p.latitude, height: p.height };
}
function coordinates(value: unknown): PlanningCadCoordinates {
  if (!value || typeof value !== 'object') return fail('请选择图纸坐标配置');
  const mode = (value as RecordValue).mode;
  const c = mode === 'local' ? object(value, ['mode', 'referenceX', 'referenceY', 'longitude', 'latitude', 'rotation', 'unit', 'axisOrder'])
    : mode === 'gaussKruger' ? object(value, ['mode', 'centralMeridian', 'hasZonePrefix', 'zoneNumber', 'unit', 'axisOrder'], ['bandWidth', 'modelOffset'])
      : mode === 'geographic' ? object(value, ['mode', 'axisOrder']) : fail('图纸坐标模式无效');
  if (!['eastNorth', 'northEast'].includes(String(c.axisOrder))) fail('图纸坐标顺序无效');
  if (mode !== 'geographic' && !['m', 'cm', 'mm'].includes(String(c.unit))) fail('图纸长度单位无效');
  if (mode === 'local') {
    number(c.referenceX, '控制点 X', -1e12, 1e12); number(c.referenceY, '控制点 Y', -1e12, 1e12);
    number(c.longitude, '控制点经度', -180, 180); number(c.latitude, '控制点纬度', -89.999999, 89.999999); number(c.rotation, '局部旋转角', -360000, 360000);
  } else if (mode === 'gaussKruger') {
    number(c.centralMeridian, '中央子午线', -180, 180); integer(c.zoneNumber, '带号', 0); if (c.zoneNumber > 60 || typeof c.hasZonePrefix !== 'boolean' || (c.hasZonePrefix && c.zoneNumber < 1)) fail('投影带号配置无效');
    if (c.bandWidth !== undefined && c.bandWidth !== 3 && c.bandWidth !== 6) fail('投影带宽无效');
    if (c.modelOffset !== undefined) { const offset = object(c.modelOffset, ['east', 'north']); number(offset.east, '摄影东偏移', -1e7, 1e7); number(offset.north, '摄影北偏移', -1e7, 1e7); }
  }
  return structuredClone(c) as PlanningCadCoordinates;
}
function source(value: unknown): PipelineSource {
  const s = object(value, ['fileName', 'sha256', 'parserVersion', 'feature']); text(s.fileName, '源图纸名称', 500);
  if (typeof s.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(s.sha256) || s.parserVersion !== 1) fail('图纸源指纹或解析版本无效');
  const f = object(s.feature, ['id', 'layer', 'sourceType', 'closed', 'points'], ['stationFactors']);
  text(f.id, '图线编号', 160); text(f.layer, '图层名称', 500); text(f.sourceType, '图线类型', 100);
  if (typeof f.closed !== 'boolean' || !Array.isArray(f.points) || f.points.length < (f.closed ? 3 : 2) || f.points.length > PIPELINE_LIMITS.sourcePoints) fail('请选择预算内的完整线段或折线');
  if (/^(?:3DFACE|SPLINE|POINT|TEXT)$/i.test(f.sourceType)) fail('该图元不是可用的管线中心线');
  for (let i = 0; i < f.points.length; i++) { const p = object(f.points[i], ['x', 'y']); number(p.x, '图线 X', -1e12, 1e12); number(p.y, '图线 Y', -1e12, 1e12); }
  if (f.stationFactors !== undefined) {
    if (!Array.isArray(f.stationFactors) || f.stationFactors.length !== f.points.length - 1 || f.closed) fail('弧长系数无效');
    for (let i = 0; i < f.stationFactors.length; i++) number(f.stationFactors[i], '弧长系数', 1, 1.00032);
  }
  return structuredClone(s) as PipelineSource;
}
function reference(value: unknown): PipelineReference {
  const r = object(value, ['longitude', 'latitude', 'height', 'modelId', 'modelName', 'transform', 'pickedAt']);
  point({ longitude: r.longitude, latitude: r.latitude, height: r.height }); text(r.modelId, '摄影模型编号', 512); text(r.modelName, '摄影模型名称', 500); date(r.pickedAt);
  if (!Array.isArray(r.transform) || ![16, 32].includes(r.transform.length)) fail('摄影变换指纹无效');
  for (let i = 0; i < r.transform.length; i++) number(r.transform[i], '摄影变换');
  return structuredClone(r) as PipelineReference;
}
function draft(value: unknown): Required<PipelineDraft> {
  const d = object(value, ['name', 'diameterMm', 'coverDepth', 'color', 'source', 'coordinates', 'reference']);
  text(d.name, '管线名称'); number(d.diameterMm, '外径（毫米）', PIPELINE_LIMITS.minDiameterMm, PIPELINE_LIMITS.maxDiameterMm); number(d.coverDepth, '管顶埋深', 0, PIPELINE_LIMITS.maxCoverDepth);
  if (typeof d.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(d.color)) fail('颜色须为六位十六进制颜色');
  return { name: d.name, diameterMm: d.diameterMm, coverDepth: d.coverDepth, color: d.color, source: source(d.source), coordinates: coordinates(d.coordinates), reference: reference(d.reference) };
}
function world(p: PipelinePoint): number[] {
  const lon = p.longitude * Math.PI / 180, lat = p.latitude * Math.PI / 180, sin = Math.sin(lat), n = 6378137 / Math.sqrt(1 - 0.0066943799901413165 * sin * sin);
  return [(n + p.height) * Math.cos(lat) * Math.cos(lon), (n + p.height) * Math.cos(lat) * Math.sin(lon), (n * (1 - 0.0066943799901413165) + p.height) * sin];
}
function distance(a: PipelinePoint, b: PipelinePoint): number { const x = world(a), y = world(b); return Math.hypot(...x.map((v, i) => v - y[i])); }
function buildPath(d: Required<PipelineDraft>): PipelinePoint[] {
  const feature: PlanningCadFeature = d.source.feature, frame = createRoadCoordinateFrame(d.coordinates, feature.points[0]);
  const local = feature.points.map(p => frame.cadToLocal(p)); if (feature.closed) local.push(local[0]);
  const height = d.reference.height - d.coverDepth - d.diameterMm / 2000;
  const geo = (p: { x: number; y: number }): PipelinePoint => point({ ...frame.localToGeo(p), height });
  const path: PipelinePoint[] = [geo(local[0])]; let total = 0;
  for (let i = 1; i < local.length; i++) {
    const a = local[i - 1], b = local[i], length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!Number.isFinite(length) || length <= 1e-8) fail('图线包含重合点或无效线段');
    total += length * (feature.stationFactors?.[i - 1] ?? 1); if (total > PIPELINE_LIMITS.maxLengthMeters) fail(`管线长度超过 ${PIPELINE_LIMITS.maxLengthMeters} 米，未截断路线`);
    let count = Math.max(1, Math.ceil(length / PIPELINE_LIMITS.maxSegmentMeters));
    // Projection scale and ellipsoidal height can make a design-grid 10 m edge
    // slightly longer in the scene; validate every actual output edge as well.
    for (;;) {
      if (path.length + count > PIPELINE_LIMITS.pathPoints) fail('完整管线路径超过点数预算，未截断路线');
      const segment = Array.from({ length: count }, (_, j) => geo({ x: a.x + (b.x - a.x) * (j + 1) / count, y: a.y + (b.y - a.y) * (j + 1) / count }));
      let previous = path[path.length - 1], max = 0;
      for (const p of segment) { max = Math.max(max, distance(previous, p)); previous = p; }
      if (max <= PIPELINE_LIMITS.maxSegmentMeters + 1e-7) { path.push(...segment); break; }
      count = Math.max(count + 1, Math.ceil(count * max / PIPELINE_LIMITS.maxSegmentMeters));
    }
  }
  return path;
}
export function buildPipelinePlan(value: PipelineDraft, options: { id: string; projectId: string; revision: number; createdAt?: string }): PipelinePlan {
  const d = draft(value); assertPipelineId(options.id); assertPipelineProject(options.projectId); integer(options.revision, '修订号', 1);
  const now = new Date().toISOString(), createdAt = options.createdAt ?? now; date(createdAt);
  return { version: 1, id: options.id, projectId: options.projectId, revision: options.revision, ...d, path: buildPath(d), createdAt, updatedAt: now };
}
export function validatePipelinePlan(value: unknown): PipelinePlan {
  const p = object(value, ['version', 'id', 'projectId', 'revision', 'name', 'source', 'coordinates', 'reference', 'diameterMm', 'coverDepth', 'color', 'path', 'createdAt', 'updatedAt']);
  if (p.version !== 1) fail('不支持的存档版本，原记录保留');
  assertPipelineId(p.id); assertPipelineProject(p.projectId); integer(p.revision, '修订号', 1); date(p.createdAt); date(p.updatedAt);
  if (p.updatedAt < p.createdAt) fail('更新时间早于创建时间');
  const d = draft({ name: p.name, diameterMm: p.diameterMm, coverDepth: p.coverDepth, color: p.color, source: p.source, coordinates: p.coordinates, reference: p.reference });
  if (!Array.isArray(p.path) || p.path.length < 2 || p.path.length > PIPELINE_LIMITS.pathPoints) fail('完整管线路径超出点数预算');
  const expected = buildPath(d); if (p.path.length !== expected.length) fail('保存路径与完整源图线不一致');
  for (let i = 0; i < p.path.length; i++) { const a = point(p.path[i]), b = expected[i]; if (Math.abs(a.longitude - b.longitude) > 1e-10 || Math.abs(a.latitude - b.latitude) > 1e-10 || Math.abs(a.height - b.height) > 1e-6) fail('保存路径与坐标或管顶埋深不一致'); }
  return structuredClone(p) as PipelinePlan;
}
export function validatePipelineList(value: unknown): PipelineListResponse {
  const v = object(value, ['version', 'projectId', 'plans']); if (v.version !== 1) fail('不支持的存档版本，原记录保留'); assertPipelineProject(v.projectId);
  if (!Array.isArray(v.plans) || v.plans.length > PIPELINE_LIMITS.plans) fail('管线数量超出预算');
  const plans: PipelinePlan[] = [], ids = new Set<string>(); let count = 0;
  for (let i = 0; i < v.plans.length; i++) { const plan = validatePipelinePlan(v.plans[i]); if (ids.has(plan.id)) fail('管线编号重复'); ids.add(plan.id); count += plan.path.length; if (count > PIPELINE_LIMITS.totalPathPoints) fail('管线累计路径点数超出预算'); plans.push(plan); }
  const result: PipelineListResponse = { version: 1, projectId: v.projectId, plans };
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > PIPELINE_LIMITS.documentBytes) fail('管线存档超过大小预算');
  return result;
}
export const validateList = validatePipelineList;
