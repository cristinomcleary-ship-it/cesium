import * as Cesium from 'cesium';
import { Matrix4, type Model } from 'cesium';
import { runtimeModelWorldFromLocal } from '../modelContactOcclusion/runtimeGeometry.ts';

type NumericArray = ArrayLike<number>;
type Attribute = { semantic?: string; type: string; count: number; componentDatatype?: number; min?: unknown; max?: unknown; normalized?: boolean; quantization?: unknown;
  typedArray?: NumericArray; buffer?: { sizeInBytes: number } };
type RuntimeNode = { node: { index: number; skin?: unknown; instances?: { attributes: Attribute[]; transformInWorldSpace?: boolean } };
  computedTransform: Matrix4; runtimePrimitives: Array<{ primitive: { attributes: Attribute[]; morphTargets?: unknown[] } }>;
  userAnimated?: boolean; runtimeSkin?: unknown; morphWeights?: number[]; transformsTypedArray?: NumericArray;
  instancingTransformsBuffer?: { sizeInBytes: number } };
type Graph = { components: { transform: Matrix4 }; axisCorrectionMatrix: Matrix4; _runtimeNodes: Array<RuntimeNode | undefined> };
type RuntimeModel = Model & { _sceneGraph?: Graph };
type InstanceReader = { computeInstanceTransforms(node: RuntimeNode, computed: Matrix4, transform: Matrix4, model: Matrix4): Matrix4[] };
type Limits = { maxNodes: number; maxPrimitives: number; maxInstances: number; maxBoxes: number; maxBytes: number; timeoutMs: number };
export const PIPELINE_RUNTIME_BOUNDS_LIMITS: Readonly<Limits> = Object.freeze({ maxNodes: 200_000, maxPrimitives: 200_000,
  maxInstances: 200_000, maxBoxes: 200_000, maxBytes: 64 * 1024 * 1024, timeoutMs: 30_000 });
export type PipelineRuntimeBox = { id: string; bounds: [number, number, number, number, number, number]; boxToWorld: number[] };
export type PipelineRuntimeBounds = { boxes: PipelineRuntimeBox[]; precision: 'primitive-bounds' | 'model-bounds'; warnings: string[];
  stats: { nodes: number; primitives: number; instances: number; boxes: number; bytes: number; milliseconds: number } };
export type PipelineRuntimeBoundsOptions = { signal?: AbortSignal; limits?: Partial<Limits>; onProgress?: (message: string) => void };
const abort = (message: string) => new DOMException(message, 'AbortError');
function matrixCheck(matrix: Matrix4): void {
  const values = Matrix4.toArray(matrix);
  const determinant = values[0] * (values[5] * values[10] - values[6] * values[9])
    - values[4] * (values[1] * values[10] - values[2] * values[9]) + values[8] * (values[1] * values[6] - values[2] * values[5]);
  if (values.some(value => !Number.isFinite(value)) || values[3] !== 0 || values[7] !== 0 || values[11] !== 0 || values[15] !== 1
    || !Number.isFinite(determinant) || determinant === 0) throw new Error('模型范围变换无效或不可逆。');
}
function point(value: unknown): [number, number, number] {
  const p = value as { x?: unknown; y?: unknown; z?: unknown } | undefined;
  const values = Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value as NumericArray) : [p?.x, p?.y, p?.z];
  if (values.length !== 3 || values.some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('模型 POSITION 范围包含无效坐标。');
  return values as [number, number, number];
}
function staticNode(node: RuntimeNode): void {
  if (node.userAnimated || node.runtimeSkin != null || node.node.skin != null || node.morphWeights?.length
    || node.runtimePrimitives.some(value => value.primitive.morphTargets?.length)) throw new Error('模型范围暂不支持骨骼、变形目标或动态节点变换。');
}

/** Metadata-only adapter for pinned Cesium 1.144.0. Never decodes model POSITION
 * or indices, never filters show/occlusion flags, and never changes model state.
 * Instance attributes contain placement only and have a separate bounded cost. */
export async function readRuntimePipelineBounds(model: Model, options: PipelineRuntimeBoundsOptions = {}): Promise<PipelineRuntimeBounds> {
  if (options.signal?.aborted) throw abort('模型范围读取已取消。');
  const sdk = Cesium as unknown as { VERSION: string; ModelReader?: InstanceReader };
  if (sdk.VERSION !== '1.144.0') throw new Error('模型范围读取与当前 Cesium 版本不匹配。');
  const limits = { ...PIPELINE_RUNTIME_BOUNDS_LIMITS, ...options.limits };
  if (Object.values(limits).some(value => !Number.isFinite(value) || value <= 0)) throw new Error('模型范围读取预算无效。');
  const started = performance.now(), world = runtimeModelWorldFromLocal(model), graph = (model as RuntimeModel)._sceneGraph!;
  if (graph._runtimeNodes.length > limits.maxNodes) throw new Error('模型范围节点数量超过预算。');
  const worldMatrix = Matrix4.fromArray(world), snapshots: Array<{ index: number; node: RuntimeNode; transform: Matrix4 }> = [];
  const stats = { nodes: 0, primitives: 0, instances: 0, boxes: 0, bytes: 0, milliseconds: 0 };
  const boxes: PipelineRuntimeBox[] = []; let lastYield = started, work = 0, missingBounds = false;
  const check = () => {
    if (options.signal?.aborted) throw abort('模型范围读取已取消。');
    if (model.isDestroyed() || (model as RuntimeModel)._sceneGraph !== graph) throw abort('模型已卸载或替换，旧范围读取已取消。');
    if (runtimeModelWorldFromLocal(model).some((value, index) => value !== world[index])) throw abort('模型定位变化，旧范围读取已取消。');
    if (performance.now() - started > limits.timeoutMs) throw new Error('模型范围读取超过时间预算。');
  };
  const charge = (bytes: number) => { if (!Number.isSafeInteger(bytes) || bytes < 0 || stats.bytes + bytes > limits.maxBytes) throw new Error('模型范围元数据超过内存预算。'); stats.bytes += bytes; };
  const yieldIfNeeded = async (force = false) => {
    if (!force && ++work < 1024 && performance.now() - lastYield < 8) return;
    check(); options.onProgress?.(`读取模型包围范围：${stats.boxes.toLocaleString()} 个，节点 ${stats.nodes}/${graph._runtimeNodes.length}`);
    await new Promise<void>(resolve => setTimeout(resolve, 0)); check(); work = 0; lastYield = performance.now();
  };
  // Validate all nodes before allowing a whole-model fallback: later animation must not be hidden by missing min/max.
  for (let index = 0; index < graph._runtimeNodes.length; index++) {
    const node = graph._runtimeNodes[index]; if (!node) continue;
    if (!Array.isArray(node.runtimePrimitives) || !node.computedTransform || !node.node) throw new Error('模型运行时节点元数据无效。');
    staticNode(node); matrixCheck(node.computedTransform); charge(16 * 8);
    snapshots.push({ index, node, transform: Matrix4.clone(node.computedTransform) }); await yieldIfNeeded();
  }
  const axisScale = Matrix4.multiplyByUniformScale(graph.axisCorrectionMatrix, Math.min(model.scale, model.maximumScale ?? Infinity), new Matrix4());
  const inverseAxisScale = Matrix4.inverse(axisScale, new Matrix4());
  await yieldIfNeeded(true);
  for (const { index, node, transform } of snapshots) {
    check(); staticNode(node);
    if (!Matrix4.equals(node.computedTransform, transform)) throw abort('模型节点变换变化，旧范围读取已取消。');
    const instances = node.node.instances, count = instances ? instances.attributes[0]?.count : 1;
    if (!Number.isSafeInteger(count) || count! < 0 || stats.instances + count! > limits.maxInstances) throw new Error('模型范围实例数量无效或超过预算。');
    stats.instances += count!;
    let placements: Matrix4[];
    if (!instances) placements = [transform];
    else if (!count) placements = [];
    else {
      if (!sdk.ModelReader?.computeInstanceTransforms) throw new Error('当前 Cesium 缺少实例范围变换接口。');
      for (const attribute of instances.attributes) {
        if (attribute.count !== count) throw new Error('模型实例属性数量不一致。');
        charge(attribute.buffer?.sizeInBytes ?? attribute.count * 4 * 8);
      }
      charge(node.instancingTransformsBuffer?.sizeInBytes ?? count! * 12 * 8); charge(count! * 16 * 8);
      // Translation-only SDK caches may contain projected 2D triples, not 3D 3x4 transforms.
      const source = node.transformsTypedArray && node.transformsTypedArray.length !== count! * 12 ? { ...node, transformsTypedArray: undefined } : node;
      const legacyNode = instances.transformInWorldSpace ? Matrix4.multiplyTransformation(graph.axisCorrectionMatrix, transform, new Matrix4()) : transform;
      placements = sdk.ModelReader.computeInstanceTransforms(source, transform, legacyNode, instances.transformInWorldSpace ? inverseAxisScale : Matrix4.IDENTITY);
      if (!node.instancingTransformsBuffer && !source.transformsTypedArray && !instances.attributes.some(value => ['TRANSLATION', 'ROTATION', 'SCALE'].includes(value.semantic ?? ''))) {
        const identity = instances.transformInWorldSpace ? Matrix4.multiplyTransformation(inverseAxisScale, legacyNode, new Matrix4()) : transform;
        placements = Array.from({ length: count! }, () => Matrix4.clone(identity));
      }
      if (placements.length !== count) throw new Error('模型实例范围数量与实际绘制不一致。');
    }
    for (const placement of placements) matrixCheck(placement);
    for (let primitiveIndex = 0; primitiveIndex < node.runtimePrimitives.length; primitiveIndex++) {
      if (++stats.primitives > limits.maxPrimitives) throw new Error('模型范围图元数量超过预算。');
      const primitive = node.runtimePrimitives[primitiveIndex].primitive;
      if (!Array.isArray(primitive.attributes)) throw new Error('模型图元属性元数据无效。');
      const position = primitive.attributes.find(value => value.semantic === 'POSITION');
      // Loader min/max provenance is ambiguous for legacy/undeclared quantization.
      // SDK primitive/model spheres derive from the same values, so cannot repair it.
      if (position?.normalized || position?.quantization != null) throw new Error('该模型的量化边界无法可靠核验，不能判断与管线范围是否重叠。');
      if (!position || position.min == null || position.max == null) { missingBounds = true; await yieldIfNeeded(); continue; }
      if (position.type !== 'VEC3' || !Number.isSafeInteger(position.count) || position.count < 0) throw new Error('模型 POSITION 范围属性无效。');
      const min = point(position.min), max = point(position.max);
      if (min.some((value, axis) => value > max[axis])) throw new Error('模型 POSITION 范围上下限颠倒。');
      if (!position.count) continue;
      if (boxes.length + placements.length > limits.maxBoxes) throw new Error('模型包围盒数量超过预算。');
      charge(placements.length * 22 * 8);
      for (let instance = 0; instance < placements.length; instance++) {
        const boxToWorld = Matrix4.multiplyTransformation(worldMatrix, placements[instance], new Matrix4()); matrixCheck(boxToWorld);
        boxes.push({ id: `node:${index}:primitive:${primitiveIndex}:instance:${instance}`, bounds: [...min, ...max], boxToWorld: Matrix4.toArray(boxToWorld) });
        stats.boxes++; await yieldIfNeeded();
      }
    }
    stats.nodes++; await yieldIfNeeded();
  }
  check();
  for (const { index, node, transform } of snapshots) {
    staticNode(node);
    if (graph._runtimeNodes[index] !== node || !Matrix4.equals(node.computedTransform, transform)) throw abort('模型节点变换变化，旧范围读取已取消。');
  }
  if (missingBounds) {
    // Public getter recomputes the world sphere from current placement even for hidden models in 1.144.0.
    const sphere = model.boundingSphere;
    if (!sphere || !Number.isFinite(sphere.radius) || sphere.radius <= 0) throw new Error('模型缺少图元范围且没有可用整体包围范围。');
    const [x, y, z] = point(sphere.center), r = sphere.radius;
    const bounds: PipelineRuntimeBox['bounds'] = [x - r, y - r, z - r, x + r, y + r, z + r];
    if (bounds.some(value => !Number.isFinite(value))) throw new Error('模型整体包围范围无效。');
    charge(22 * 8); check(); stats.boxes = 1; stats.milliseconds = performance.now() - started;
    return { boxes: [{ id: 'model-bounds', bounds, boxToWorld: Matrix4.toArray(Matrix4.IDENTITY) }], precision: 'model-bounds',
      warnings: ['部分图元缺少边界元数据，采用整个模型包围球的包围盒，可能扩大重叠提示。'], stats };
  }
  if (!boxes.length) throw new Error('模型没有可用包围范围，无法判断重叠。');
  stats.milliseconds = performance.now() - started;
  return { boxes, precision: 'primitive-bounds', warnings: [], stats };
}
