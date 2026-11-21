/** Small synthetic, public test geometry. No production data or files are read or modified. */
export function syntheticHologramFixture(pileScale = 1) {
  const coordinates = [-1, -2, -3, 1, -2, -3, 1, 2, -3, -1, 2, -3, -1, -2, 3, 1, -2, 3, 1, 2, 3, -1, 2, 3, 9999, 9999, 9999];
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
  const binary = new Uint8Array(9 * 16 + indices.byteLength), binaryView = new DataView(binary.buffer);
  for (let point = 0; point < 9; point++) for (let axis = 0; axis < 3; axis++) binaryView.setFloat32(point * 16 + axis * 4, coordinates[point * 3 + axis], true);
  binary.set(new Uint8Array(indices.buffer), 9 * 16);
  const raw = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Source_Zup_to_glTF_Yup', rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], children: [1, 2] },
      { name: 'pile', mesh: 0, translation: [10, 20, 30], scale: [1, 1, pileScale], extras: { componentId: 'pile' } },
      { name: 'column', mesh: 1, translation: [10, 20, 42], extras: { componentId: 'column' } }],
    meshes: ['pile', 'column'].map(name => ({ name, primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] })),
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true }],
    buffers: [{ byteLength: binary.byteLength }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 9 * 16, byteStride: 16 }, { buffer: 0, byteOffset: 9 * 16, byteLength: indices.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 9, type: 'VEC3', min: [-1, -2, -3], max: [9999, 9999, 9999] }, { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' }] };
  const json = new TextEncoder().encode(JSON.stringify(raw)), padded = Math.ceil(json.length / 4) * 4;
  const bytes = new ArrayBuffer(28 + padded + binary.byteLength), view = new DataView(bytes), all = new Uint8Array(bytes);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.byteLength, true);
  view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true); all.fill(32, 20, 20 + padded); all.set(json, 20);
  view.setUint32(20 + padded, binary.byteLength, true); view.setUint32(24 + padded, 0x004e4942, true); all.set(binary, 28 + padded);
  const catalog = { schema: 'jiashan/component-library/2.0', modelRevision: 'synthetic-test', units: 'm', geometryFile: 'models/full.glb',
    groups: [{ id: 'root', name: '合成结构', parentId: null }],
    components: ['pile', 'column'].map(id => ({ id, name: id, parentId: 'root', unitId: 'TEST', type: id, typeName: id === 'pile' ? '桩基' : '墩柱', visible: true, occlusion: true,
      geometryRef: { file: 'models/full.glb', node: id, mesh: id } })), referenceGeometry: [] };
  const structure = { unitId: 'TEST', model: 'model.glb', componentIds: ['pile', 'column'], linkedSupportIds: [], sourceLocalCoordinates: true, coordinateFrame: 'source Z_UP' };
  return { bytes, raw, catalog, structure };
}

/** Indexed source-coordinate prisms for classification tests. Geometry is synthetic and immutable. */
export function syntheticClassifiedHologramFixture(specs: { id: string; type: string; rings: { z: number; points: [number, number][] }[] }[]) {
  const chunks: Uint8Array[] = [], bufferViews: { buffer: number; byteOffset: number; byteLength: number }[] = [];
  const accessors: { bufferView: number; componentType: number; count: number; type: string }[] = [];
  let binaryLength = 0;
  const meshes = specs.map(spec => {
    const positions = new Float32Array(spec.rings.flatMap(ring => ring.points.flatMap(point => [...point, ring.z]))), size = spec.rings[0].points.length;
    const indexes: number[] = [];
    for (let index = 1; index < size - 1; index++) { indexes.push(0, index, index + 1); const top = size * (spec.rings.length - 1); indexes.push(top, top + index + 1, top + index); }
    for (let level = 0; level < spec.rings.length - 1; level++) for (let index = 0; index < size; index++) {
      const a = level * size + index, b = level * size + (index + 1) % size, c = a + size, d = b + size; indexes.push(a, b, c, b, d, c);
    }
    const indices = new Uint32Array(indexes), positionIndex = accessors.length, indexIndex = positionIndex + 1;
    for (const [array, componentType, count, type] of [[positions, 5126, positions.length / 3, 'VEC3'], [indices, 5125, indices.length, 'SCALAR']] as const) {
      const data = new Uint8Array(array.buffer); accessors.push({ bufferView: bufferViews.length, componentType, count, type });
      bufferViews.push({ buffer: 0, byteOffset: binaryLength, byteLength: data.length }); chunks.push(data); binaryLength += data.length;
    }
    return { name: spec.id, primitives: [{ attributes: { POSITION: positionIndex }, indices: indexIndex }] };
  });
  const raw = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Source_Zup_to_glTF_Yup', rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], children: specs.map((_, index) => index + 1) }, ...specs.map((spec, mesh) => ({ name: spec.id, mesh, extras: { componentId: spec.id } }))],
    meshes, buffers: [{ byteLength: binaryLength }], bufferViews, accessors };
  const encoded = new TextEncoder().encode(JSON.stringify(raw)), padded = Math.ceil(encoded.length / 4) * 4, bytes = new ArrayBuffer(28 + padded + binaryLength), view = new DataView(bytes), all = new Uint8Array(bytes);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.byteLength, true); view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true);
  all.fill(32, 20, 20 + padded); all.set(encoded, 20); view.setUint32(20 + padded, binaryLength, true); view.setUint32(24 + padded, 0x004e4942, true);
  let offset = 28 + padded; for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; }
  const catalog = { schema: 'jiashan/component-library/2.0', modelRevision: 'synthetic-test', units: 'm', geometryFile: 'models/full.glb', groups: [{ id: 'root', name: '合成结构', parentId: null }],
    components: specs.map(spec => ({ id: spec.id, name: spec.id, parentId: 'root', unitId: 'TEST', type: spec.type, typeName: spec.type, visible: true, occlusion: true, geometryRef: { file: 'models/full.glb', node: spec.id, mesh: spec.id } })), referenceGeometry: [] };
  return { bytes, raw, catalog };
}
