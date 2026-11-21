import type { EngineeringCatalog } from '../engineeringComponents/catalog';
import type { AutomaticDimension, HologramGeometry, Vector3 } from './measurements';

export type ClassificationItem = { key: string; label: string; value?: number; unit?: 'm' | '件'; reason: string; editable?: boolean };
type Point2 = [number, number];
export type GeometricProfile = {
  rectangle?: { length: number; width: number; start: Point2; longEnd: Point2; shortEnd: Point2; center: Point2 };
  circle?: { diameter: number; center: Point2 };
  center?: Point2; circleReason: string; rectangleReason: string;
};
const cross = (o: Point2, a: Point2, b: Point2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const distance = (a: Point2, b: Point2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** Deduplicate and simplify only within the stated geometric tolerance; never use catalog bounds. */
function hull(points: Point2[], tolerance: number): Point2[] {
  const sorted = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), unique: Point2[] = [];
  for (const point of sorted) if (!unique.length || distance(point, unique[unique.length - 1]) > tolerance) unique.push(point);
  if (unique.length < 3) return unique;
  const half = (input: Point2[]) => {
    const result: Point2[] = [];
    for (const point of input) {
      while (result.length > 1 && cross(result[result.length - 2], result[result.length - 1], point) <= tolerance * distance(result[result.length - 2], point)) result.pop();
      result.push(point);
    }
    result.pop(); return result;
  };
  return [...half(unique), ...half(unique.slice().reverse())];
}
function circle(points: Point2[], tolerance: number): GeometricProfile['circle'] {
  // Four corners of a square also lie on a circle: require actual circumferential coverage.
  if (points.length < 12) return;
  const a = points[0], b = points[Math.floor(points.length / 3)], c = points[Math.floor(2 * points.length / 3)];
  const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1], determinant = 2 * (bx * cy - by * cx);
  if (Math.abs(determinant) <= tolerance * tolerance) return;
  const center: Point2 = [a[0] + (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / determinant,
    a[1] + (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / determinant];
  const radii = points.map(point => distance(point, center)), radius = radii.reduce((sum, value) => sum + value, 0) / radii.length;
  if (radius <= tolerance || radii.some(value => Math.abs(value - radius) > tolerance)) return;
  const angles = points.map(point => Math.atan2(point[1] - center[1], point[0] - center[0])).sort((a, b) => a - b);
  if (angles.some((angle, index) => ((index + 1 < angles.length ? angles[index + 1] : angles[0] + 2 * Math.PI) - angle) > Math.PI / 4 + 1e-6)) return;
  return { diameter: 2 * radius, center };
}
function rectangle(points: Point2[], tolerance: number): GeometricProfile['rectangle'] {
  if (points.length !== 4) return;
  const edges = points.map((point, index) => [points[(index + 1) % 4][0] - point[0], points[(index + 1) % 4][1] - point[1]] as Point2);
  const lengths = edges.map(edge => Math.hypot(...edge));
  if (lengths.some(length => length <= tolerance)) return;
  for (let index = 0; index < 4; index++) {
    const a = edges[index], b = edges[(index + 1) % 4];
    if (Math.abs(a[0] * b[0] + a[1] * b[1]) > tolerance * Math.max(lengths[index], lengths[(index + 1) % 4])) return;
  }
  if (Math.abs(lengths[0] - lengths[2]) > tolerance || Math.abs(lengths[1] - lengths[3]) > tolerance) return;
  const longIndex = lengths[0] >= lengths[1] ? 0 : 1, start = points[longIndex], longEnd = points[(longIndex + 1) % 4], shortEnd = points[(longIndex + 3) % 4];
  return { length: distance(start, longEnd), width: distance(start, shortEnd), start, longEnd, shortEnd,
    center: [(points[0][0] + points[2][0]) / 2, (points[0][1] + points[2][1]) / 2] };
}
/** Static source-Z-up POSITION samples only. All distinct vertex-height sections must agree. */
export function analyzeGeometricProfile(points: Vector3[], minimum: Vector3, maximum: Vector3): GeometricProfile {
  const fallback: GeometricProfile = { circleReason: '不能判定单一直径：未通过圆截面、周向覆盖及各高度等径共心校验。', rectangleReason: '不能判定定向长宽：实际截面不是已验证的等截面正交四边形。' };
  if (points.length > 100_000) return { ...fallback, circleReason: '该构件超出分类几何计算预算，保留实际轴向跨度。', rectangleReason: '该构件超出分类几何计算预算，保留实际轴向跨度。' };
  // Float32 source precision: 0.1 mm minimum, plus 1 ppm of geometric extent.
  const tolerance = Math.max(0.0001, ...maximum.map((value, axis) => (value - minimum[axis]) * 0.000001));
  const ordered = points.slice().sort((a, b) => a[2] - b[2]), sections: Vector3[][] = [];
  for (const point of ordered) {
    const current = sections[sections.length - 1];
    if (!current || Math.abs(point[2] - current[0][2]) > tolerance) sections.push([point]); else current.push(point);
    if (sections.length > 128) return { ...fallback, circleReason: '顶点高程层超过128层，不能可靠验证单一直径。', rectangleReason: '顶点高程层超过128层，不能可靠验证定向等截面。' };
  }
  if (sections.length < 2 || maximum[2] - minimum[2] <= tolerance) return fallback;
  const outlines = sections.map(section => hull(section.map(point => [point[0], point[1]]), tolerance));
  const circles = outlines.map(points => circle(points, tolerance)), rectangles = outlines.map(points => rectangle(points, tolerance));
  const firstCircle = circles[0], firstRectangle = rectangles[0];
  if (firstCircle && circles.every(value => value && distance(value.center, firstCircle.center) <= tolerance && Math.abs(value.diameter - firstCircle.diameter) <= 2 * tolerance)) {
    fallback.circle = firstCircle; fallback.center = firstCircle.center;
  }
  // Match actual rectangle vertices, not merely equal lengths: rotated/twisted or tapered sections fail.
  if (firstRectangle && rectangles.every(value => value) && outlines.every(points => points.every(point => outlines[0].some(first => distance(point, first) <= tolerance)))) {
    fallback.rectangle = firstRectangle; fallback.center = firstRectangle.center;
  }
  return fallback;
}

/** Catalog supplies semantic type only. Numeric results always come from the verified resource's vertices. */
export function classifyHologramGeometry(geometry: HologramGeometry, catalog: EngineeringCatalog, geometryVersion: string): void {
  const groups = new Map<string, string[]>();
  for (const id of geometry.components.keys()) {
    const type = catalog.itemsById.get(id)?.type;
    if (type) { const ids = groups.get(type) ?? []; ids.push(id); groups.set(type, ids); }
  }
  for (const [id, component] of geometry.components) {
    component.measurements = component.measurements.filter(item => ['axisX', 'axisY', 'axisZ'].includes(item.key));
    const item = catalog.itemsById.get(id), type = item?.type, profile = component.profile, peers = type ? groups.get(type) ?? [] : [];
    const rows: ClassificationItem[] = [], low = component.minimum[2], high = component.maximum[2];
    component.classification = rows;
    const unavailable = (key: string, label: string, reason: string) => rows.push({ key, label, reason });
    const add = (key: string, label: string, value: number, method: AutomaticDimension['method'], start: Vector3, end: Vector3, reason: string) => {
      component.measurements.push({ key, label, value, unit: 'm', method, geometryVersion, start, end });
      rows.push({ key, label, value, unit: 'm', reason, editable: true });
    };
    if (type) rows.push({ key: 'resourceTypeCount', label: `本资源${item?.typeName ?? type}实际件数`, value: peers.length, unit: '件', reason: '只统计当前已核验结构包内同一目录类型的实际构件，不含包外关联支承或参考对象。' });
    else unavailable('resourceTypeCount', '同类型件数', '缺少已核验目录类型，不能合并统计。');
    const rectangle = profile.rectangle, circle = profile.circle;
    if (type === 'pile' || type === 'column') {
      add('verticalSpan', type === 'pile' ? '桩实际竖向跨度' : '柱实际竖向跨度', high - low, 'source-z-span', [component.center[0], component.center[1], low], [component.center[0], component.center[1], high], '实际顶点源 Z 最大值减最小值；不冒充斜构件轴长或设计长度。');
      if (circle) add('circularDiameter', '经校验圆截面外径', circle.diameter, 'source-validated-circle', [circle.center[0] - circle.diameter / 2, circle.center[1], low], [circle.center[0] + circle.diameter / 2, circle.center[1], low], '每一顶点高程层的外凸包至少12个周向顶点；径向误差及等径共心误差通过校验。模型几何值，不是设计值。');
      else unavailable('circularDiameter', '圆截面外径', profile.circleReason);
      if (type === 'column' && !circle && !rectangle) unavailable('crossSection', '柱截面尺寸', '截面非已验证等径圆形或等截面矩形，不能用轴向包围盒代替柱截面尺寸。');
    }
    if (type === 'cap' || (type === 'column' && rectangle)) {
      if (rectangle) {
        const zPoint = (point: Point2): Vector3 => [point[0], point[1], low];
        add('orientedLength', type === 'cap' ? '承台定向几何长边' : '柱矩形截面长边', rectangle.length, 'source-oriented-rectangle', zPoint(rectangle.start), zPoint(rectangle.longEnd), '实际源 XY 截面凸包四角正交，各高度截面一致；沿真实边方向量测，不采用轴向 AABB。');
        add('orientedWidth', type === 'cap' ? '承台定向几何短边' : '柱矩形截面短边', rectangle.width, 'source-oriented-rectangle', zPoint(rectangle.start), zPoint(rectangle.shortEnd), '实际矩形边方向量测；等长边不推定工程纵横方向。');
      } else { unavailable('orientedLength', '承台定向几何长边', profile.rectangleReason); unavailable('orientedWidth', '承台定向几何短边', profile.rectangleReason); }
      if (type === 'cap') {
        add('orientedHeight', '承台实际竖向高度', high - low, 'source-z-span', [component.center[0], component.center[1], low], [component.center[0], component.center[1], high], '实际顶点源 Z 高差；不推定斜置构件法向厚度。');
        rows.push({ key: 'sourceTopZ', label: '承台顶部源 Z 坐标', value: high, unit: 'm', reason: '源坐标高程；高程基准未核验，不是正式标高。' }, { key: 'sourceBottomZ', label: '承台底部源 Z 坐标', value: low, unit: 'm', reason: '源坐标高程；高程基准未核验，不是正式标高。' });
      }
    }
    if (!['pile', 'column', 'cap'].includes(type ?? '')) unavailable('semanticDimensions', '分类尺寸', `当前类型“${item?.typeName ?? type ?? '未知'}”没有经核验的专属尺寸语义；保留 XYZ 实际轴向跨度，不猜测厚度、直径或设计参数。`);
    if (peers.length < 2) unavailable('nearestCenterSpacing', '同类型最近中心水平间距', '本资源内不足两件同类型构件，不能给出中心间距。');
    else if (!profile.center || peers.some(peer => !geometry.components.get(peer)!.profile.center)) unavailable('nearestCenterSpacing', '同类型最近中心水平间距', '至少一件同类型构件未通过等截面圆形/矩形中心校验，不能用包围盒中心冒充工程中心。');
    else if (peers.length > 2000) unavailable('nearestCenterSpacing', '同类型最近中心水平间距', '同类型构件超过2000件，超过精确最近邻计算预算。');
    else {
      let nearest: string | undefined, spacing = Infinity;
      for (const peer of peers) if (peer !== id) { const value = distance(profile.center, geometry.components.get(peer)!.profile.center!); if (value < spacing) { spacing = value; nearest = peer; } }
      if (nearest) { const other = geometry.components.get(nearest)!;
        add('nearestCenterSpacing', '同类型最近中心水平间距', spacing, 'source-validated-center-spacing', [...profile.center, component.center[2]], [...other.profile.center!, component.center[2]], `本资源内同类型几何中心的源 XY 最短距离；最近构件 ${nearest}。不代表设计布置间距或三维斜距。`); }
    }
  }
}
