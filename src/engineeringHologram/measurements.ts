import { Cartesian3, Matrix4, Quaternion, TranslationRotationScale } from 'cesium';
import type { EngineeringModelBindings } from '../engineeringComponents/catalog';
import type { DimensionAnnotationValue, DimensionUnit } from '../constructionProgress/types';
import { analyzeGeometricProfile, type ClassificationItem, type GeometricProfile } from './classification';

export type Vector3 = [number, number, number];
export type AutomaticDimension = { key: string; label: string; value: number; unit: 'm'; method: 'source-axis-aabb' | 'source-z-span' | 'source-validated-circle' | 'source-oriented-rectangle' | 'source-validated-center-spacing'; geometryVersion: string; start: Vector3; end: Vector3 };
export type HologramComponentGeometry = {
  componentId: string; nodeName: string; originalMatrix: Matrix4; sourceToParent: Matrix4;
  minimum: Vector3; maximum: Vector3; center: Vector3; measurements: AutomaticDimension[]; profile: GeometricProfile; classification?: ClassificationItem[];
};
export type HologramPreviewMesh = { componentId: string; positions: number[]; indices: number[] };
export type HologramGeometry = { sourceToGltf: Matrix4; components: Map<string, HologramComponentGeometry>; center: Vector3; vertexCount: number; previewMeshes?: HologramPreviewMesh[] };
type GltfNode = { name: string; mesh?: number; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; children?: number[]; skin?: unknown };
type Accessor = { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean; sparse?: unknown };
type Gltf = { scene?: number; scenes: { nodes: number[] }[]; nodes: GltfNode[];
  meshes: { primitives: { attributes: { POSITION?: number }; indices?: number; mode?: number; targets?: unknown; extensions?: unknown }[] }[];
  accessors: Accessor[]; buffers: { uri?: string; byteLength: number }[];
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  images?: { uri?: string }[]; animations?: unknown[]; extensionsRequired?: string[] };
const fail = (text: string): never => { throw new Error(`全息几何量测：${text}`); };
const tuple = (point: Cartesian3): Vector3 => [point.x, point.y, point.z];
const finite = (values: readonly number[], length: number): boolean => values.length === length && values.every(Number.isFinite);
export function gltfNodeMatrix(node: GltfNode): Matrix4 {
  if (node.matrix) { if (!finite(node.matrix, 16)) fail('节点矩阵无效'); return Matrix4.fromArray(node.matrix); }
  const translation = node.translation ?? [0, 0, 0], rotation = node.rotation ?? [0, 0, 0, 1], scale = node.scale ?? [1, 1, 1];
  if (!finite(translation, 3) || !finite(rotation, 4) || !finite(scale, 3) || scale.some(value => value === 0)) fail('节点变换无效');
  return Matrix4.fromTranslationRotationScale(new TranslationRotationScale(Cartesian3.fromArray(translation), new Quaternion(rotation[0], rotation[1], rotation[2], rotation[3]), Cartesian3.fromArray(scale)));
}
/** Reads actual referenced POSITION vertices. Catalog AABBs are never passed off as measured geometry or design dimensions. */
export function measureHologramGeometry(bytes: ArrayBuffer, raw: unknown, bindings: EngineeringModelBindings, geometryVersion: string, collectPreview = false): HologramGeometry {
  const gltf = raw as Gltf;
  if (!Array.isArray(gltf.buffers) || gltf.buffers.length !== 1 || gltf.buffers.some(buffer => buffer.uri)
    || gltf.images?.some(image => image.uri)) fail('仅支持无外部请求的完整 GLB');
  if (gltf.animations?.length || gltf.nodes.some(node => node.skin !== undefined)) fail('当前仅支持静态结构，不对动画或蒙皮给出错误量测');
  if (gltf.extensionsRequired?.some(extension => !['KHR_materials_unlit'].includes(extension))) fail('当前资源包含未支持的必需压缩或几何扩展');
  const view = new DataView(bytes), jsonLength = view.getUint32(12, true), binaryHeader = 20 + jsonLength;
  if (binaryHeader + 8 > bytes.byteLength || view.getUint32(binaryHeader + 4, true) !== 0x004e4942) fail('GLB 缺少二进制几何');
  const binaryStart = binaryHeader + 8, binaryLength = view.getUint32(binaryHeader, true);
  if (binaryStart + binaryLength !== bytes.byteLength || gltf.buffers[0].byteLength > binaryLength) fail('二进制几何长度无效');
  const roots = gltf.scenes[gltf.scene ?? 0]?.nodes;
  if (roots?.length !== 1 || gltf.nodes[roots[0]]?.name !== 'Source_Zup_to_glTF_Yup') fail('未识别源工程 Z-up 坐标系，停止自动量测');
  const sourceToGltf = gltfNodeMatrix(gltf.nodes[roots[0]]);
  const expectedRoot = Matrix4.fromTranslationQuaternionRotationScale(Cartesian3.ZERO,
    new Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2), new Cartesian3(1, 1, 1));
  if (!Matrix4.equalsEpsilon(sourceToGltf, expectedRoot, 1e-8)) fail('源坐标轴变换与已核验工程约定不一致');
  const gltfToSource = Matrix4.inverseTransformation(sourceToGltf, new Matrix4());
  const globals = new Map<number, Matrix4>(), parentGlobals = new Map<number, Matrix4>();
  const queue = roots.map(index => ({ index, parent: Matrix4.IDENTITY }));
  for (let offset = 0; offset < queue.length; offset++) {
    const { index, parent } = queue[offset], global = Matrix4.multiply(parent, gltfNodeMatrix(gltf.nodes[index]), new Matrix4());
    if (globals.has(index)) fail('节点层次包含循环');
    globals.set(index, global); parentGlobals.set(index, parent);
    for (const child of gltf.nodes[index].children ?? []) queue.push({ index: child, parent: global });
  }
  const readAccessor = (index: number, position: boolean): { count: number; read(index: number): number[] } => {
    const accessor = gltf.accessors?.[index];
    if (!accessor || accessor.sparse || accessor.normalized || !Number.isSafeInteger(accessor.count) || accessor.count < 1
      || accessor.count > 6_000_000 || accessor.type !== (position ? 'VEC3' : 'SCALAR')
      || (position ? accessor.componentType !== 5126 : ![5121, 5123, 5125].includes(accessor.componentType))) fail('不支持或无效的顶点/索引访问器');
    const buffer = gltf.bufferViews?.[accessor.bufferView!];
    if (!buffer || buffer.buffer !== 0) fail('访问器未绑定本 GLB 二进制');
    const scalarBytes = accessor.componentType === 5121 ? 1 : accessor.componentType === 5123 ? 2 : 4;
    const count = position ? 3 : 1, stride = buffer.byteStride ?? scalarBytes * count;
    const relative = (buffer.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    if (![relative, stride, buffer.byteLength].every(Number.isSafeInteger) || relative < 0 || stride < scalarBytes * count
      || relative + stride * (accessor.count - 1) + scalarBytes * count > binaryLength
      || (accessor.byteOffset ?? 0) + stride * (accessor.count - 1) + scalarBytes * count > buffer.byteLength) fail('访问器越界');
    return { count: accessor.count, read(index) {
      if (!Number.isInteger(index) || index < 0 || index >= accessor.count) return fail('三角索引超出顶点数量');
      return Array.from({ length: count }, (_, axis) => {
        const offset = binaryStart + relative + index * stride + axis * scalarBytes;
        const value = position ? view.getFloat32(offset, true) : scalarBytes === 1 ? view.getUint8(offset) : scalarBytes === 2 ? view.getUint16(offset, true) : view.getUint32(offset, true);
        if (!Number.isFinite(value)) fail('顶点包含非有限坐标'); return value;
      });
    } };
  };
  const components = new Map<string, HologramComponentGeometry>(), previewMeshes: HologramPreviewMesh[] = []; let vertexCount = 0;
  const totalMin: Vector3 = [Infinity, Infinity, Infinity], totalMax: Vector3 = [-Infinity, -Infinity, -Infinity];
  for (const binding of bindings.bindings) {
    if (binding.nodeIndices.length !== 1) fail('构件节点映射不唯一');
    const nodeIndex = binding.nodeIndices[0], node = gltf.nodes[nodeIndex], mesh = gltf.meshes[node.mesh!];
    const transform = Matrix4.multiply(gltfToSource, globals.get(nodeIndex)!, new Matrix4());
    const minimum: Vector3 = [Infinity, Infinity, Infinity], maximum: Vector3 = [-Infinity, -Infinity, -Infinity];
    const sourcePoints: Vector3[] = [];
    const preview: HologramPreviewMesh = { componentId: binding.componentId, positions: [], indices: [] };
    for (const primitive of mesh.primitives) {
      if ((primitive.mode ?? 4) !== 4 || primitive.targets || primitive.extensions) fail('当前仅量测无变形、无压缩的静态三角面');
      const positions = readAccessor(primitive.attributes.POSITION!, true);
      const indices = primitive.indices === undefined ? undefined : readAccessor(primitive.indices, false);
      const count = indices?.count ?? positions.count;
      if (count % 3) fail('三角索引数量不完整');
      const used = new Set<number>();
      for (let i = 0; i < count; i++) used.add(indices ? indices.read(i)[0] : i);
      vertexCount += used.size; if (vertexCount > 2_000_000) fail('单元顶点数超过量测预算');
      const previewIndices = new Map<number, number>();
      for (const index of used) {
        const point = tuple(Matrix4.multiplyByPoint(transform, Cartesian3.fromArray(positions.read(index)), new Cartesian3()));
        if (sourcePoints.length <= 100_000) sourcePoints.push(point); // Keep one overflow sentinel; classification fails closed beyond its budget.
        for (let axis = 0; axis < 3; axis++) { minimum[axis] = Math.min(minimum[axis], point[axis]); maximum[axis] = Math.max(maximum[axis], point[axis]); }
        if (collectPreview) { previewIndices.set(index, preview.positions.length / 3); preview.positions.push(...point); }
      }
      if (collectPreview) for (let index = 0; index < count; index++) preview.indices.push(previewIndices.get(indices ? indices.read(index)[0] : index)!);
    }
    if (collectPreview) previewMeshes.push(preview);
    if (!finite(minimum, 3) || !finite(maximum, 3)) fail('构件没有可量测顶点');
    const center = minimum.map((value, axis) => (value + maximum[axis]) / 2) as Vector3;
    const measurements = ['X', 'Y', 'Z'].map((axis, index): AutomaticDimension => {
      const start = [...minimum] as Vector3, end = [...minimum] as Vector3; end[index] = maximum[index];
      return { key: `axis${axis}`, label: `模型${axis}轴向跨度`, value: maximum[index] - minimum[index], unit: 'm', method: 'source-axis-aabb', geometryVersion, start, end };
    });
    components.set(binding.componentId, { componentId: binding.componentId, nodeName: node.name, originalMatrix: gltfNodeMatrix(node),
      sourceToParent: Matrix4.multiply(Matrix4.inverse(parentGlobals.get(nodeIndex)!, new Matrix4()), sourceToGltf, new Matrix4()), minimum, maximum, center, measurements, profile: analyzeGeometricProfile(sourcePoints, minimum, maximum) });
    for (let axis = 0; axis < 3; axis++) { totalMin[axis] = Math.min(totalMin[axis], minimum[axis]); totalMax[axis] = Math.max(totalMax[axis], maximum[axis]); }
  }
  if (!components.size) fail('资源没有受控构件');
  return { sourceToGltf, components, center: totalMin.map((value, axis) => (value + totalMax[axis]) / 2) as Vector3, vertexCount, ...(collectPreview ? { previewMeshes } : {}) };
}
export const convertDimension = (value: number, from: DimensionUnit, to: DimensionUnit): number => value * ({ m: 1, cm: 0.01, mm: 0.001 }[from]) / ({ m: 1, cm: 0.01, mm: 0.001 }[to]);
export function automaticAnnotation(measurement: AutomaticDimension): DimensionAnnotationValue {
  const anchor = measurement.start.map((value, axis) => (value + measurement.end[axis]) / 2) as Vector3;
  const offset: Vector3 = measurement.key === 'axisX' ? [0, -2, 1] : measurement.key === 'axisY' ? [-2, 0, 1] : [2, 2, 0];
  return { displayValue: null, unit: 'm', text: measurement.label, anchor, offset, leaderEnd: [...measurement.end], leader: true, visible: true,
    automatic: { value: measurement.value, unit: 'm', method: measurement.method, geometryVersion: measurement.geometryVersion } };
}
export function dimensionLabel(value: DimensionAnnotationValue): string {
  const number = value.displayValue ?? (value.automatic ? convertDimension(value.automatic.value, value.automatic.unit, value.unit) : null);
  const source = value.displayValue !== null ? '人工展示' : value.automatic ? '模型量测' : '自定义';
  return `${value.text ?? ''} ${value.prefix ?? ''}${number === null ? '' : Number(number.toFixed(4))}${number === null ? '' : ` ${value.unit}`}${value.suffix ?? ''}〔${source}〕`.trim();
}
