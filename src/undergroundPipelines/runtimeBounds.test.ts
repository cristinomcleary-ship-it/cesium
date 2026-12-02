import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import * as Cesium from 'cesium';
import { BoundingSphere, Cartesian2, Cartesian3, Cartesian4, ComponentDatatype, HeightReference, Matrix3, Matrix4, type Model } from 'cesium';
import { readRuntimePipelineBounds } from './runtimeBounds.ts';

const matrix = (x = 0, y = 0, z = 0) => Matrix4.fromTranslation(new Cartesian3(x, y, z));
function position(min: unknown = new Cartesian3(-1, -2, -3), max: unknown = new Cartesian3(1, 2, 3)) {
  return { semantic: 'POSITION', type: 'VEC3', count: 900_000_000, min, max,
    get typedArray(): never { throw new Error('POSITION array must never be read'); },
    get buffer(): never { throw new Error('POSITION GPU buffer must never be read'); } };
}
function primitive(attribute = position()) {
  return { attributes: [attribute], get indices(): never { throw new Error('indices must never be read'); } };
}
const node = (index = 0, primitives = [primitive()], computedTransform = matrix()): any => ({
  node: { index }, computedTransform, runtimePrimitives: primitives.map(primitive => ({ primitive })), show: false,
});
function fixture(nodes = [node()]): any {
  return { ready: true, isDestroyed: () => false, show: false, modelMatrix: matrix(100, 200, 300), scale: 1,
    maximumScale: undefined, minimumPixelSize: 0, activeAnimations: { length: 0 }, heightReference: HeightReference.NONE,
    _sceneGraph: { components: { transform: matrix() }, axisCorrectionMatrix: matrix(), _runtimeNodes: nodes },
    boundingSphere: new BoundingSphere(new Cartesian3(100, 200, 300), 10) };
}
const worldPoint = (box: { boxToWorld: number[] }, point = Cartesian3.ZERO) => Matrix4.multiplyByPoint(Matrix4.fromArray(box.boxToWorld), point, new Cartesian3());

test('hidden billion-vertex models use complete min/max metadata without reading any positions or indices', async () => {
  const model = fixture([node(0, [primitive(), primitive(position([10, 20, 30], [11, 22, 33]))], matrix(3, 4, 5))]);
  const result = await readRuntimePipelineBounds(model as Model);
  assert.equal(result.precision, 'primitive-bounds'); assert.deepEqual(result.warnings, []); assert.equal(result.boxes.length, 2);
  assert.deepEqual(result.boxes[0].bounds, [-1, -2, -3, 1, 2, 3]); assert.deepEqual(result.boxes[1].bounds, [10, 20, 30, 11, 22, 33]);
  assert.deepEqual(worldPoint(result.boxes[0]), new Cartesian3(103, 204, 305));
  assert.equal(model.show, false); assert.equal(model._sceneGraph._runtimeNodes[0].show, false);
  assert.ok(result.stats.bytes < 1024); assert.equal(result.stats.primitives, 2);
});

test('model, component root, axis correction, capped scale and nonuniform node placement retain their transform order', async () => {
  const transform = Matrix4.multiplyByScale(matrix(2, 0, 0), new Cartesian3(2, 3, 4), new Matrix4());
  const model = fixture([node(0, [primitive()], transform)]);
  model.scale = 9; model.maximumScale = 3; model._sceneGraph.components.transform = matrix(4, 0, 0);
  model._sceneGraph.axisCorrectionMatrix = Matrix4.fromRotationTranslation(Matrix3.fromRotationZ(Math.PI / 2));
  model._sceneGraph.computedModelMatrix = matrix(-99999, -99999, -99999);
  const result = await readRuntimePipelineBounds(model), point = worldPoint(result.boxes[0], new Cartesian3(1, 1, 1));
  assert.ok(Cartesian3.equalsEpsilon(point, new Cartesian3(95, 212, 312), 1e-12));
});

test('instance translations use original 3D transforms and do not mistake a projected 2D cache for placement', async () => {
  const item = node(0, [primitive(), primitive()], matrix(5, 0, 0));
  item.node.instances = { attributes: [{ semantic: 'TRANSLATION', type: 'VEC3', componentDatatype: ComponentDatatype.FLOAT,
    count: 2, typedArray: new Float32Array([10, 0, 0, 20, 0, 0]) }] };
  item.transformsTypedArray = new Float32Array([700, 800, 900, 800, 900, 1000]);
  const result = await readRuntimePipelineBounds(fixture([item]));
  assert.equal(result.boxes.length, 4); assert.deepEqual(result.boxes.map(box => worldPoint(box).x), [115, 125, 115, 125]);
  assert.equal(new Set(result.boxes.map(box => box.id)).size, 4);
});

test('packed instance placement and legacy world-space semantics preserve current root scale', async () => {
  const item = node(0, [primitive()], matrix(5, 0, 0)); let placementReads = 0;
  item.node.instances = { transformInWorldSpace: true, attributes: [{ semantic: 'TRANSLATION', type: 'VEC3', componentDatatype: ComponentDatatype.FLOAT, count: 1 }] };
  item.instancingTransformsBuffer = { sizeInBytes: 48,
    getBufferData(target: Float32Array) { placementReads++; target.set([1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30]); } };
  const model = fixture([item]); model.scale = 2;
  const result = await readRuntimePipelineBounds(model);
  assert.equal(placementReads, 1); assert.deepEqual(worldPoint(result.boxes[0]), new Cartesian3(115, 220, 330));
});

test('feature-ID-only instances retain their distinct boxes at the identity placement', async () => {
  const item = node(); item.node.instances = { attributes: [{ semantic: '_FEATURE_ID', type: 'SCALAR', componentDatatype: ComponentDatatype.FLOAT,
    count: 2, typedArray: new Float32Array([0, 1]) }] };
  const result = await readRuntimePipelineBounds(fixture([item]));
  assert.equal(result.boxes.length, 2); assert.deepEqual(result.boxes[0].boxToWorld, result.boxes[1].boxToWorld);
});

test('missing primitive metadata replaces all partial boxes with a clearly labelled conservative model bound', async () => {
  const missing = position(); missing.min = undefined;
  const result = await readRuntimePipelineBounds(fixture([node(0, [primitive(), primitive(missing)])]));
  assert.equal(result.precision, 'model-bounds'); assert.equal(result.boxes.length, 1); assert.equal(result.stats.boxes, 1);
  assert.deepEqual(result.boxes[0].bounds, [90, 190, 290, 110, 210, 310]);
  assert.deepEqual(result.boxes[0].boxToWorld, Matrix4.toArray(Matrix4.IDENTITY)); assert.match(result.warnings[0], /整个模型.*可能扩大/);
});

test('missing overall bounds and malformed primitive metadata fail explicitly instead of returning an empty clear result', async () => {
  const missing = position(); missing.max = undefined;
  const noSphere = fixture([node(0, [primitive(missing)])]); noSphere.boundingSphere = undefined;
  await assert.rejects(readRuntimePipelineBounds(noSphere), /没有可用整体/);
  await assert.rejects(readRuntimePipelineBounds(fixture([node(0, [primitive(position([0, NaN, 0], [1, 1, 1]))])])), /无效坐标/);
  await assert.rejects(readRuntimePipelineBounds(fixture([node(0, [primitive(position([2, 0, 0], [1, 1, 1]))])])), /上下限颠倒/);
  await assert.rejects(readRuntimePipelineBounds(fixture([node(0, [])])), /没有可用包围范围/);
});

test('a later animated node cannot be concealed by an earlier missing-bound fallback', async () => {
  const missing = position(); missing.min = undefined;
  const dynamic = node(1); dynamic.runtimeSkin = {};
  await assert.rejects(readRuntimePipelineBounds(fixture([node(0, [primitive(missing)]), dynamic])), /不支持/);
});

test('static guards reject animation, terrain deformation and vertex shaders while permitting fragment-only styling', async () => {
  for (const mutate of [
    (model: any) => { model.activeAnimations.length = 1; }, (model: any) => { model.minimumPixelSize = 5; },
    (model: any) => { model.heightReference = HeightReference.CLAMP_TO_GROUND; }, (model: any) => { model.hasVerticalExaggeration = true; },
    (model: any) => { model.customShader = { vertexShaderText: 'void vertexMain() {}' }; },
    (model: any) => { model._sceneGraph._runtimeNodes[0].userAnimated = true; },
    (model: any) => { model._sceneGraph._runtimeNodes[0].runtimePrimitives[0].primitive.morphTargets = [{}]; },
  ]) { const model = fixture(); mutate(model); await assert.rejects(readRuntimePipelineBounds(model), /不支持/); }
  const styled = fixture(); styled.customShader = { fragmentShaderText: 'void fragmentMain() {}' };
  assert.equal((await readRuntimePipelineBounds(styled)).boxes.length, 1);
});

test('node, primitive, instance, box, memory and elapsed-time budgets reject without truncation', async () => {
  const two = () => fixture([node(0, [primitive(), primitive()]), node(1)]);
  for (const limits of [{ maxNodes: 1 }, { maxPrimitives: 1 }, { maxInstances: 1 }, { maxBoxes: 1 }, { maxBytes: 1 }, { timeoutMs: 0.000001 }])
    await assert.rejects(readRuntimePipelineBounds(two(), { limits }), /预算/);
  await assert.rejects(readRuntimePipelineBounds(fixture(), { limits: { maxBoxes: 0 } }), /预算无效/);
  const item = node(); item.node.instances = { attributes: [{ count: 200001 }] };
  await assert.rejects(readRuntimePipelineBounds(fixture([item])), /实例数量/);
});

test('cancellation, model replacement and root or node movement invalidate yielded work', async () => {
  const pre = new AbortController(); pre.abort();
  await assert.rejects(readRuntimePipelineBounds(fixture(), { signal: pre.signal }), { name: 'AbortError' });
  const controller = new AbortController();
  await assert.rejects(readRuntimePipelineBounds(fixture(), { signal: controller.signal, onProgress: () => controller.abort() }), { name: 'AbortError' });
  for (const mutate of [(model: any) => { model.modelMatrix = matrix(1, 2, 3); },
    (model: any) => { model._sceneGraph = {}; },
    (model: any) => { model._sceneGraph._runtimeNodes[0].computedTransform = matrix(2, 0, 0); },
    (model: any) => { model.isDestroyed = () => true; }]) {
    const model = fixture(); await assert.rejects(readRuntimePipelineBounds(model, { onProgress: () => mutate(model) }), { name: 'AbortError' });
  }
});

test('real pinned loader/decoder normalized and WEB3D cases all fail closed instead of trusting ambiguous min/max', async () => {
  // Execute the installed SDK functions themselves: no copied loader algorithm, browser or real asset needed.
  const file = resolve('node_modules/@cesium/engine/Source/Scene/GltfLoader.js');
  const parsed = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = new Set(['fromArray', 'getDefault', 'getQuantizationDivisor', 'dequantizeMinMax', 'setQuantizationFromWeb3dQuantizedAttributes', 'createAttribute']);
  const pieces = parsed.statements.filter(node => ts.isFunctionDeclaration(node) && names.has(node.name?.text ?? '')
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => declaration.name.getText(parsed) === 'minimumBoundsByType')).map(node => node.getText(parsed));
  assert.equal(pieces.length, 7);
  const moduleAt = (path: string) => import(pathToFileURL(resolve(`node_modules/@cesium/engine/Source/${path}`)).href);
  const [attributeType, components, defined, extension, stride, semantic] = await Promise.all([
    moduleAt('Scene/AttributeType.js'), moduleAt('Scene/ModelComponents.js'), moduleAt('Core/defined.js'),
    moduleAt('Scene/hasExtension.js'), moduleAt('Scene/GltfPipeline/getAccessorByteStride.js'), moduleAt('Scene/VertexAttributeSemantic.js'),
  ]);
  const dependencies = { Cartesian2, Cartesian3, Cartesian4, ComponentDatatype, AttributeType: attributeType.default,
    Attribute: components.default.Attribute, ModelComponents: components.default, defined: defined.default,
    hasExtension: extension.default, getAccessorByteStride: stride.default, VertexAttributeSemantic: semantic.default };
  const create = new Function(...Object.keys(dependencies), pieces.join('\n') + '\nreturn createAttribute;')(...Object.values(dependencies));
  const reader = (Cesium as unknown as { ModelReader: { readAttributeAsTypedArray(attribute: unknown): ArrayLike<number> } }).ModelReader;
  const decodeMatrix = [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 10, 20, 30, 1];
  const scenarios = [
    { name: 'KHR normalized', required: ['KHR_mesh_quantization'], normalized: true, min: [32767, 32767, 32767], max: [65535, 65535, 65535], contains: true },
    { name: 'normalized without KHR declaration', required: [], normalized: true, min: [32767, 32767, 32767], max: [65535, 65535, 65535], contains: false },
    { name: 'WEB3D explicit decoded bounds', required: [], normalized: false, min: [0, 0, 0], max: [2, 2, 2], contains: true,
      extension: { decodeMatrix, decodedMin: [10, 20, 30], decodedMax: [11, 21, 31] } },
    { name: 'WEB3D missing decoded bounds', required: [], normalized: false, min: [0, 0, 0], max: [2, 2, 2], contains: false, extension: { decodeMatrix } },
  ];
  for (const scenario of scenarios) {
    const accessor = { componentType: ComponentDatatype.UNSIGNED_SHORT, type: 'VEC3', count: 2, byteOffset: 0, normalized: scenario.normalized,
      min: scenario.min, max: scenario.max, ...(scenario.extension ? { extensions: { WEB3D_quantized_attributes: scenario.extension } } : {}) };
    const attribute = create({ accessors: [accessor], extensionsRequired: scenario.required }, 0, 'position', 'POSITION', undefined);
    attribute.typedArray = new Uint16Array([...scenario.min, ...scenario.max]);
    const decoded = Array.from(reader.readAttributeAsTypedArray(attribute));
    const min = [attribute.min.x, attribute.min.y, attribute.min.z], max = [attribute.max.x, attribute.max.y, attribute.max.z];
    const contains = decoded.every((value, index) => value >= min[index % 3] - 1e-7 && value <= max[index % 3] + 1e-7);
    assert.equal(contains, scenario.contains, `${scenario.name}: validate the observed SDK boundary behavior`);
    Object.defineProperty(attribute, 'typedArray', { get() { throw new Error('reader must not decode positions'); } });
    const item = node(); item.runtimePrimitives = [{ primitive: { attributes: [attribute] } }];
    await assert.rejects(readRuntimePipelineBounds(fixture([item])), /量化边界无法可靠核验/, scenario.name);
  }
});
