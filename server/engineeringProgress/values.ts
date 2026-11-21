import type { Actor } from '../management/domain.ts';
import type { EngineeringCatalog } from '../../src/engineeringComponents/catalog.ts';
import type { DimensionAnnotationValue, EngineeringProgressScope, HologramDisplayValue } from '../../src/constructionProgress/types.ts';
import { authorize, canonical, check, fields, object, text } from './domain.ts';
function finite(value: unknown, min = -10000000, max = 10000000): number { check(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max, 'HOLOGRAM_NUMBER', '配置数值无效或超出范围'); return value; }
function vector(value: unknown): [number, number, number] { check(Array.isArray(value) && value.length === 3, 'HOLOGRAM_VECTOR', '坐标必须为三维向量'); return value.map(v => finite(v)) as [number, number, number]; }
function boolean(value: unknown): boolean { check(typeof value === 'boolean', 'HOLOGRAM_BOOLEAN', '配置布尔值无效'); return value; }
function unit(value: unknown): 'm' | 'mm' | 'cm' { check(value === 'm' || value === 'mm' || value === 'cm', 'DIMENSION_UNIT', '标注单位无效'); return value; }
function label(value: unknown, max = 500): string { check(typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/.test(value), 'DIMENSION_TEXT', '标注文字无效'); return value; }
export function validateDisplay(raw: unknown, catalog: EngineeringCatalog): HologramDisplayValue {
 const v = object(raw); fields(v, ['mode', 'opacity', 'wireframe', 'direction', 'distance', 'level', 'visible', 'step', 'componentId', 'rotation', 'scale', 'hiddenComponentIds']);
 check(v.mode === 'overlay' || v.mode === 'exploded', 'HOLOGRAM_MODE', '全息模式无效'); check(v.level === 'whole' || v.level === 'component', 'HOLOGRAM_LEVEL', '展开层级无效');
 const result: HologramDisplayValue = { mode: v.mode, opacity: finite(v.opacity, 0, 1), wireframe: boolean(v.wireframe), direction: vector(v.direction), distance: finite(v.distance, 0, 100000), level: v.level, visible: boolean(v.visible) };
 check(Math.hypot(...result.direction) > 0, 'HOLOGRAM_DIRECTION', '展开方向不能为零');
 if (v.step !== undefined) { check(Number.isSafeInteger(v.step), 'HOLOGRAM_STEP', '展开层数应为整数'); result.step = finite(v.step, 0, 100000); }
 if (v.componentId !== undefined) { result.componentId = text(v.componentId, '构件编号', 2048); check(catalog.itemsById.get(result.componentId)?.kind === 'component', 'HOLOGRAM_MEMBER', '构件不在目录'); }
 if (v.rotation !== undefined) result.rotation = vector(v.rotation);
 if (v.scale !== undefined) result.scale = finite(v.scale, 0.000001, 10000);
 if (v.hiddenComponentIds !== undefined) { check(Array.isArray(v.hiddenComponentIds) && v.hiddenComponentIds.length <= 100000, 'HOLOGRAM_MEMBER', '显隐构件列表无效'); result.hiddenComponentIds = [...new Set(v.hiddenComponentIds.map(id => text(id, '构件编号', 2048)))]; check(result.hiddenComponentIds.every(id => catalog.itemsById.get(id)?.kind === 'component'), 'HOLOGRAM_MEMBER', '显隐构件不在目录'); }
 return result;
}
/** Fixed measurement provenance pairs; this validates the contract, not server-side geometry. */
const automaticDimensionMethods = new Map<string, string>([
 ['axisX', 'source-axis-aabb'], ['axisY', 'source-axis-aabb'], ['axisZ', 'source-axis-aabb'],
 ['verticalSpan', 'source-z-span'], ['circularDiameter', 'source-validated-circle'],
 ['orientedLength', 'source-oriented-rectangle'], ['orientedWidth', 'source-oriented-rectangle'], ['orientedHeight', 'source-z-span'],
 ['nearestCenterSpacing', 'source-validated-center-spacing'],
]);
export function validateAnnotation(raw: unknown, actor: Actor, scope: EngineeringProgressScope, measurementKey: string, previous?: DimensionAnnotationValue): DimensionAnnotationValue {
 const v = object(raw); if (previous?.design?.verified && canonical(v.design ?? null) !== canonical(previous.design)) authorize(actor, 'confirm'); fields(v, ['displayValue', 'text', 'unit', 'prefix', 'suffix', 'anchor', 'offset', 'leader', 'visible', 'deleted', 'leaderEnd', 'automatic', 'design']);
 const expectedMethod = automaticDimensionMethods.get(measurementKey);
 check(measurementKey.startsWith('custom:') || expectedMethod !== undefined, 'DIMENSION_KEY', '仅支持已定义几何量测或custom:自定义标注');
 const result: DimensionAnnotationValue = { displayValue: v.displayValue === null ? null : finite(v.displayValue, 0), unit: unit(v.unit), anchor: vector(v.anchor), offset: vector(v.offset), leader: boolean(v.leader), visible: boolean(v.visible) };
 for (const k of ['text', 'prefix', 'suffix'] as const) if (v[k] !== undefined) result[k] = label(v[k]);
 if (v.deleted !== undefined) result.deleted = boolean(v.deleted);
 if (v.leaderEnd !== undefined) result.leaderEnd = vector(v.leaderEnd);
 if (v.automatic !== undefined) {
  check(!measurementKey.startsWith('custom:'), 'DIMENSION_AUTOMATIC', '自定义标注不能伪造自动量测');
  const a = object(v.automatic); fields(a, ['value', 'unit', 'method', 'geometryVersion']);
  const geometryVersion = text(a.geometryVersion, '几何版本', 160); check(geometryVersion === scope.modelRevision || geometryVersion === scope.assetFingerprint, 'DIMENSION_VERSION', '量测几何版本与作用域不一致', 409);
  const method = text(a.method, '量测方法'); check(method === expectedMethod, 'DIMENSION_METHOD', '量测方法与量测项不匹配');
  result.automatic = { value: finite(a.value, 0), unit: unit(a.unit), method, geometryVersion };
 }
 if (v.design !== undefined) { const d = object(v.design); fields(d, ['value', 'unit', 'source', 'verified']); const verified = boolean(d.verified); if (verified && canonical(d) !== canonical(previous?.design ?? null)) authorize(actor, 'confirm'); result.design = { value: finite(d.value, 0), unit: unit(d.unit), source: text(d.source, '设计来源', 2000), verified }; }
 return result;
}