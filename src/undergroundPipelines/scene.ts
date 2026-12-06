import { BoundingSphere, Cartesian3, Color, ColorGeometryInstanceAttribute, ComponentDatatype, Geometry,
  GeometryAttribute, GeometryAttributes, GeometryInstance, Matrix4, PerInstanceColorAppearance, Primitive, PrimitiveType,
  Transforms, type Viewer } from 'cesium';
import type { PipelinePlan } from './types';

const SIDES = 20, BANDS = 10;
export const PIPELINE_RENDER_VERTEX_LIMIT = 2_000_000;
export type PipelineSceneNode = { key: string; plan: PipelinePlan; primitive: Primitive; bounds: BoundingSphere; vertices: number };
const cancelled = () => new DOMException('管线生成已取消', 'AbortError');
export const pipelineVertexEstimate = (points: number) => points * (BANDS + 1) * SIDES + (points - 1) * 2 * SIDES;

/** Rounded pipe bodies and junctions match the collision capsule-chain envelope.
 * Existing primitives, globe depth, imagery and model materials are never changed. */
export async function preparePipelineNode(plan: PipelinePlan, key: string, signal?: AbortSignal): Promise<PipelineSceneNode> {
  if (signal?.aborted) throw cancelled();
  const count = pipelineVertexEstimate(plan.path.length);
  if (count > PIPELINE_RENDER_VERTEX_LIMIT) throw new Error('单条管线超过显示顶点预算，请拆分图线。');
  const radius = plan.diameterMm / 2000;
  const world = plan.path.map(p => Cartesian3.fromDegrees(p.longitude, p.latitude, p.height));
  const matrix = Transforms.eastNorthUpToFixedFrame(world[0]);
  const inverse = Matrix4.inverseTransformation(matrix, new Matrix4());
  const points = world.map(p => Matrix4.multiplyByPoint(inverse, p, new Cartesian3()));
  const positions = new Float64Array(count * 3), normals = new Float32Array(count * 3);
  const indices: number[] = []; let offset = 0;
  const vertex = (p: Cartesian3, n: Cartesian3) => {
    positions[offset * 3] = p.x; positions[offset * 3 + 1] = p.y; positions[offset * 3 + 2] = p.z;
    normals[offset * 3] = n.x; normals[offset * 3 + 1] = n.y; normals[offset * 3 + 2] = n.z; return offset++;
  };
  const tick = async (index: number) => {
    if ((index & 31) !== 0) return;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (signal?.aborted) throw cancelled();
  };
  for (let i = 0; i < points.length; i++) {
    await tick(i);
    const center = points[i], base = offset;
    for (let band = 0; band <= BANDS; band++) {
      const lat = -Math.PI / 2 + Math.PI * band / BANDS;
      for (let side = 0; side < SIDES; side++) {
        const angle = 2 * Math.PI * side / SIDES;
        const normal = new Cartesian3(Math.cos(lat) * Math.cos(angle), Math.cos(lat) * Math.sin(angle), Math.sin(lat));
        vertex(Cartesian3.add(center, Cartesian3.multiplyByScalar(normal, radius, new Cartesian3()), new Cartesian3()), normal);
      }
    }
    for (let band = 0; band < BANDS; band++) for (let side = 0; side < SIDES; side++) {
      const a = base + band * SIDES + side, b = base + band * SIDES + (side + 1) % SIDES;
      indices.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
    }
    if (!i) continue;
    const start = points[i - 1], axis = Cartesian3.subtract(center, start, new Cartesian3());
    if (Cartesian3.magnitudeSquared(axis) < 1e-14) throw new Error('管线路径包含重合点，未替换原管线。');
    Cartesian3.normalize(axis, axis);
    const east = Cartesian3.normalize(Cartesian3.cross(axis, Math.abs(axis.z) < .9 ? Cartesian3.UNIT_Z : Cartesian3.UNIT_X, new Cartesian3()), new Cartesian3());
    const north = Cartesian3.cross(axis, east, new Cartesian3()), cylinderBase = offset;
    for (const end of [start, center]) for (let side = 0; side < SIDES; side++) {
      const angle = 2 * Math.PI * side / SIDES;
      const normal = Cartesian3.add(Cartesian3.multiplyByScalar(east, Math.cos(angle), new Cartesian3()), Cartesian3.multiplyByScalar(north, Math.sin(angle), new Cartesian3()), new Cartesian3());
      vertex(Cartesian3.add(end, Cartesian3.multiplyByScalar(normal, radius, new Cartesian3()), new Cartesian3()), normal);
    }
    for (let side = 0; side < SIDES; side++) {
      const a = cylinderBase + side, b = cylinderBase + (side + 1) % SIDES;
      indices.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
    }
  }
  if (signal?.aborted) throw cancelled();
  const geometry = new Geometry({ attributes: Object.assign(new GeometryAttributes(), {
    position: new GeometryAttribute({ componentDatatype: ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: positions }),
    normal: new GeometryAttribute({ componentDatatype: ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: normals }),
  }), indices: Uint32Array.from(indices), primitiveType: PrimitiveType.TRIANGLES, boundingSphere: BoundingSphere.fromVertices(positions) });
  const primitive = new Primitive({ geometryInstances: new GeometryInstance({ geometry, id: { undergroundPipelineId: plan.id },
    attributes: { color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(plan.color)) } }),
    modelMatrix: matrix, appearance: pipelineAppearance(false), asynchronous: false, allowPicking: false });
  const bounds = BoundingSphere.fromPoints(world); bounds.radius += radius;
  return { key, plan, primitive, bounds, vertices: offset };
}

function pipelineAppearance(xray: boolean): PerInstanceColorAppearance {
  return new PerInstanceColorAppearance({ closed: false, translucent: xray, faceForward: true,
    renderState: { depthTest: { enabled: !xray }, depthMask: !xray } });
}

export class PipelineScene {
  private readonly nodes = new Map<string, PipelineSceneNode>();
  private readonly visible = new Map<string, boolean>();
  private suspensions = 0;
  private xray = false;
  private presentationVisible?: boolean;
  constructor(private readonly viewer: Viewer) {}
  private isShown(key: string): boolean { return !this.suspensions && (this.presentationVisible ?? this.visible.get(key) ?? true); }
  private get effectiveXray(): boolean { return this.presentationVisible === undefined && this.xray; }
  get vertices(): number { return [...this.nodes.values()].reduce((sum, node) => sum + node.vertices, 0); }
  canFit(plan: PipelinePlan, key: string): boolean { return this.vertices - (this.nodes.get(key)?.vertices ?? 0) + pipelineVertexEstimate(plan.path.length) <= PIPELINE_RENDER_VERTEX_LIMIT; }
  put(node: PipelineSceneNode): void {
    if (!this.canFit(node.plan, node.key)) { node.primitive.destroy(); throw new Error('管线累计显示顶点超过预算，请缩小路线或移除不再需要的管线。'); }
    const previous = this.nodes.get(node.key);
    try { node.primitive.appearance = pipelineAppearance(this.effectiveXray); this.viewer.scene.primitives.add(node.primitive); }
    catch (error) { if (!node.primitive.isDestroyed()) node.primitive.destroy(); throw error; }
    this.nodes.set(node.key, node);
    node.primitive.show = this.isShown(node.key);
    if (previous) this.viewer.scene.primitives.remove(previous.primitive);
    this.viewer.scene.requestRender();
  }
  remove(key: string): void {
    const node = this.nodes.get(key); if (node) this.viewer.scene.primitives.remove(node.primitive);
    this.nodes.delete(key); this.visible.delete(key); this.viewer.scene.requestRender();
  }
  setVisible(key: string, visible: boolean): void {
    this.visible.set(key, visible); const node = this.nodes.get(key);
    if (node) node.primitive.show = this.isShown(key); this.viewer.scene.requestRender();
  }
  setXray(value: boolean): void {
    if (this.xray === value) return;
    this.xray = value;
    if (this.presentationVisible !== undefined) return;
    for (const node of this.nodes.values()) node.primitive.appearance = pipelineAppearance(this.effectiveXray);
    this.viewer.scene.requestRender();
  }
  setPresentationVisible(value: boolean | undefined): void {
    if (value === this.presentationVisible) return;
    const previousXray = this.effectiveXray;
    this.presentationVisible = value;
    for (const [key, node] of this.nodes) {
      node.primitive.show = this.isShown(key);
      if (this.effectiveXray !== previousXray) node.primitive.appearance = pipelineAppearance(this.effectiveXray);
    }
    this.viewer.scene.requestRender();
  }
  getPresentationBounds(): BoundingSphere[] {
    return [...this.nodes.values()].filter(node => node.primitive.show && node.key !== 'preview').map(node => node.bounds);
  }
  locate(key: string): void { const node = this.nodes.get(key); if (node) void this.viewer.camera.flyToBoundingSphere(node.bounds, { duration: .8 }); }
  suspend(): () => void {
    this.suspensions++; for (const node of this.nodes.values()) node.primitive.show = false;
    this.viewer.scene.requestRender(); let released = false;
    return () => { if (released) return; released = true; this.suspensions--;
      for (const [key, node] of this.nodes) node.primitive.show = this.isShown(key);
      this.viewer.scene.requestRender(); };
  }
  clear(): void { for (const key of [...this.nodes.keys()]) this.remove(key); }
  destroy(): void { this.clear(); }
}
