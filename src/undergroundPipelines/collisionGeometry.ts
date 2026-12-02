import { PIPELINE_COLLISION_LIMITS, type PipelineCollisionBounds, type PipelineCollisionInput, type PipelineCollisionLimits,
  type PipelineCollisionPoint, type PipelineCollisionProgress, type PipelineCollisionResult } from './collisionTypes';

type Point = PipelineCollisionPoint;
const abort = () => new DOMException('管线范围检测已取消。', 'AbortError');
class RangeBudgetError extends Error {}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function matrix(value: readonly number[], label: string, metric = false): void {
  if (value.length !== 16 || value.some(v => !Number.isFinite(v)) || value[3] !== 0 || value[7] !== 0 || value[11] !== 0 || value[15] !== 1) throw new Error(`${label}不是有限仿射矩阵。`);
  const a = value.slice(0, 3), b = value.slice(4, 7), c = value.slice(8, 11), det = dot(a, cross(b, c));
  if (!Number.isFinite(det) || det === 0) throw new Error(`${label}不可逆。`);
  if (metric && [dot(a, a) - 1, dot(b, b) - 1, dot(c, c) - 1, dot(a, b), dot(a, c), dot(b, c)].some(v => Math.abs(v) > 1e-9)) throw new Error('范围检测坐标必须为正交米制，不能缩放管线半径。');
}
function multiply(a: readonly number[], b: readonly number[]): number[] {
  return Array.from({ length: 16 }, (_, i) => { const row = i % 4, column = Math.floor(i / 4); let sum = 0; for (let k = 0; k < 4; k++) sum += a[row + k * 4] * b[k + column * 4]; return sum; });
}
const textValid = (v: string) => typeof v === 'string' && v.length > 0 && v.length <= 2048;
export function pipelineCollisionLimits(overrides: Partial<PipelineCollisionLimits> = {}): PipelineCollisionLimits {
  const limits = { ...PIPELINE_COLLISION_LIMITS, ...overrides };
  const hard: PipelineCollisionLimits = { maxSources: 1024, maxSegments: 65536, maxBoxes: 500_000,
    maxInputBytes: 256 * 1024 * 1024, maxEstimatedBytes: 1024 * 1024 * 1024, maxChecks: 50_000_000, maxHits: 100_000, timeoutMs: 120_000 };
  for (const key of Object.keys(hard) as (keyof PipelineCollisionLimits)[]) if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > hard[key]) throw new Error(`管线范围预算 ${key} 无效或超过硬上限。`);
  return limits;
}
/** Bounded metadata only. No model vertices, indices, topology or shared contact queue. */
export function inspectPipelineCollisionInput(input: PipelineCollisionInput) {
  const limits = pipelineCollisionLimits(input.limits); matrix(input.worldToLocal, '世界到任务坐标', true);
  if (!input.segments.length || input.segments.length > limits.maxSegments) throw new Error('管线段数为空或超过范围检测预算。');
  const ids = new Set<string>();
  for (const s of input.segments) {
    if (!textValid(s.id) || ids.has(s.id) || s.a.length !== 3 || s.b.length !== 3 || [...s.a, ...s.b, s.radius].some(v => !Number.isFinite(v) || Math.abs(v) > 1e8) || s.radius <= 0) throw new Error('管线段编号、局部坐标或半径无效。');
    ids.add(s.id);
  }
  const targets = new Set<string>();
  if (input.sources.length + (input.unresolved?.length ?? 0) > limits.maxSources) throw new Error('范围检测模型数量超过预算。');
  for (const item of [...input.sources, ...(input.unresolved ?? []).map(u => ({ id: u.sourceId }))]) {
    if (!textValid(item.id) || targets.has(item.id)) throw new Error('范围检测模型编号为空、重复或过长。'); targets.add(item.id);
  }
  const totalTargets = input.totalTargets ?? targets.size;
  if (!Number.isSafeInteger(totalTargets) || totalTargets < targets.size || totalTargets > limits.maxSources) throw new Error('范围检测预期模型数量无效。');
  let sourceBoxes = 0, inputBytes = input.segments.length * 64 + 128;
  for (const source of input.sources) {
    if (!textValid(source.name) || !Array.isArray(source.boxes)) throw new Error('范围检测模型名称或范围集合无效。');
    sourceBoxes += source.boxes.length; inputBytes += (source.id.length + source.name.length) * 2;
    if (sourceBoxes > limits.maxBoxes) throw new Error('管线范围数量超过预算；没有截断范围。');
    for (const box of source.boxes) {
      if (box.id !== undefined && !textValid(box.id)) throw new Error('范围编号无效或过长。');
      inputBytes += (box.bounds.length + box.boxToWorld.length) * 8 + (box.id?.length ?? 0) * 2;
      if (inputBytes > limits.maxInputBytes) throw new Error('管线范围输入超过内存预算；没有截断范围。');
    }
    for (const warning of source.warnings ?? []) { if (!textValid(warning)) throw new Error('范围说明无效或过长。'); inputBytes += warning.length * 2; }
  }
  // Includes caller objects, structured-cloned Worker objects and transformed ranges.
  const estimatedBytes = inputBytes * 2 + sourceBoxes * 1536 + input.segments.length * 256 + limits.maxHits * 512;
  if (sourceBoxes > limits.maxBoxes || inputBytes > limits.maxInputBytes || estimatedBytes > limits.maxEstimatedBytes) throw new Error('管线范围数量或内存估算超过预算；没有截断范围。');
  return { limits, totalTargets, sourceBoxes, inputBytes, estimatedBytes };
}

/** Eight transformed corners form a deliberately conservative ENU AABB. */
export function pipelineRangeInLocal(bounds: readonly number[], boxToWorld: readonly number[], worldToLocal: readonly number[]): PipelineCollisionBounds {
  if (bounds.length !== 6 || bounds.some(v => !Number.isFinite(v)) || bounds.slice(0, 3).some((v, k) => v > bounds[k + 3])) throw new Error('模型范围坐标无效。');
  matrix(boxToWorld, '模型范围变换'); matrix(worldToLocal, '世界到任务坐标', true);
  const m = multiply(worldToLocal, boxToWorld), out: PipelineCollisionBounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const x = bounds[corner & 1 ? 3 : 0], y = bounds[corner & 2 ? 4 : 1], z = bounds[corner & 4 ? 5 : 2];
    for (let k = 0; k < 3; k++) {
      const v = m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12];
      if (!Number.isFinite(v) || Math.abs(v) > 1e8) throw new Error('模型范围超出有限局部米制坐标预算。');
      out[k] = Math.min(out[k], v); out[k + 3] = Math.max(out[k + 3], v);
    }
  }
  return out;
}

/** Exact continuous segment-to-AABB distance. The squared distance is quadratic
 * between at most six slab crossings; minimize each interval, never sample it. */
export function pipelineSegmentBoxDistance(a: Point, b: Point, bounds: readonly number[]) {
  const d = b.map((v, k) => v - a[k]), cuts = [0, 1];
  for (let k = 0; k < 3; k++) if (d[k] !== 0) for (const edge of [bounds[k], bounds[k + 3]]) {
    const t = (edge - a[k]) / d[k]; if (t > 0 && t < 1) cuts.push(t);
  }
  cuts.sort((x, y) => x - y);
  let distanceSquared = Infinity, segment: Point = [...a], box: Point = [...a];
  const evaluate = (t: number) => {
    const p = a.map((v, k) => v + d[k] * t) as Point, q = p.map((v, k) => clamp(v, bounds[k], bounds[k + 3])) as Point;
    const value = p.reduce((sum, v, k) => sum + (v - q[k]) ** 2, 0);
    if (value < distanceSquared) { distanceSquared = value; segment = p; box = q; }
  };
  for (const t of cuts) evaluate(t);
  for (let i = 1; i < cuts.length; i++) {
    const lo = cuts[i - 1], hi = cuts[i], mid = (lo + hi) / 2; let aa = 0, ab = 0;
    for (let k = 0; k < 3; k++) {
      const value = a[k] + d[k] * mid;
      const edge = value < bounds[k] ? bounds[k] : value > bounds[k + 3] ? bounds[k + 3] : undefined;
      if (edge !== undefined) { aa += d[k] ** 2; ab += d[k] * (a[k] - edge); }
    }
    if (aa > 0) evaluate(clamp(-ab / aa, lo, hi));
  }
  return { distanceSquared, segment, box };
}

export function detectPipelineCollisions(input: PipelineCollisionInput, options: { shouldAbort?: () => boolean; onProgress?: (value: PipelineCollisionProgress) => void } = {}): PipelineCollisionResult {
  const started = performance.now(), result: PipelineCollisionResult = {
    status: 'failed', verdict: 'unknown', hits: [], checkedTargets: 0, totalTargets: input.totalTargets ?? input.sources.length + (input.unresolved?.length ?? 0),
    unresolved: [...(input.unresolved ?? [])], warnings: [], stats: { sourceBoxes: 0, testedBoxes: 0, inputBytes: 0, estimatedBytes: 0, checks: 0, milliseconds: 0 },
  };
  let limits: PipelineCollisionLimits; const completed = new Set<string>();
  const check = () => { if (options.shouldAbort?.()) throw abort(); if (limits && performance.now() - started > limits.timeoutMs) throw new RangeBudgetError('管线范围检测超过时间预算。'); };
  const spend = () => { check(); if (++result.stats.checks > limits.maxChecks) throw new RangeBudgetError('管线与模型范围检查次数超过预算。'); };
  const unresolved = (sourceId: string, reason: string) => { if (!result.unresolved.some(u => u.sourceId === sourceId)) result.unresolved.push({ sourceId, reason }); };
  try {
    check(); const inspected = inspectPipelineCollisionInput(input); limits = inspected.limits;
    const { sourceBoxes, inputBytes, estimatedBytes } = inspected; Object.assign(result.stats, { sourceBoxes, inputBytes, estimatedBytes }); result.totalTargets = inspected.totalTargets;
    const listed = input.sources.length + result.unresolved.length;
    if (result.totalTargets > listed) unresolved('__missing__', `${result.totalTargets - listed} 个预期模型未提供范围。`);
    if (!result.totalTargets) unresolved('__scope__', '没有可核验模型范围，未作范围不重叠判断。');
    for (const source of input.sources) {
      try {
        check(); options.onProgress?.({ phase: 'geometry', sourceId: source.id, message: `转换模型范围：${source.name}`, checkedTargets: result.checkedTargets, totalTargets: result.totalTargets });
        if (!source.boxes.length) throw new Error('模型未提供可核验的范围。');
        // Validate the complete source before publishing any of its witnesses.
        const ranges = source.boxes.map(box => { check(); return pipelineRangeInLocal(box.bounds, box.boxToWorld, input.worldToLocal); });
        for (const reason of source.warnings ?? []) result.warnings!.push({ sourceId: source.id, reason });
        if (source.precision === 'model-bounds' && !source.warnings?.length) result.warnings!.push({ sourceId: source.id, reason: '使用模型整体范围，疑似碰撞需现场复核。' });
        options.onProgress?.({ phase: 'query', sourceId: source.id, message: `检查管线与模型范围：${source.name}`, checkedTargets: result.checkedTargets, totalTargets: result.totalTargets });
        const hitSegments = new Set<string>();
        for (let index = 0; index < ranges.length; index++) {
          check(); const bounds = ranges[index]; result.stats.testedBoxes++;
          for (const segment of input.segments) {
            if (hitSegments.has(segment.id)) continue; spend();
            const epsilon = Math.max(1, ...bounds.map(Math.abs), ...segment.a.map(Math.abs), ...segment.b.map(Math.abs), segment.radius) * Number.EPSILON * 128, radius = segment.radius + epsilon;
            if (segment.a.some((v, k) => Math.min(v, segment.b[k]) - radius > bounds[k + 3] || Math.max(v, segment.b[k]) + radius < bounds[k])) continue;
            const closest = pipelineSegmentBoxDistance(segment.a, segment.b, bounds);
            if (closest.distanceSquared > radius ** 2) continue;
            if (result.hits.length >= limits.maxHits) throw new RangeBudgetError('疑似碰撞数量超过预算；其余范围未标为完成。');
            const distance = Math.sqrt(closest.distanceSquared), pipe = distance > epsilon
              ? closest.segment.map((v, k) => v + (closest.box[k] - v) * segment.radius / distance) as Point : [...closest.segment] as Point;
            result.hits.push({ sourceId: source.id, sourceName: source.name, segmentId: segment.id, boxId: source.boxes[index].id,
              pointOnCenterline: closest.segment, pointOnPipe: pipe, pointOnObstacle: closest.box, distanceMeters: distance, radiusMeters: segment.radius,
              relation: 'range-overlap', geometryMode: 'model-range' }); hitSegments.add(segment.id);
          }
        }
        result.checkedTargets++; completed.add(source.id);
      } catch (error) {
        if ((error as Error)?.name === 'AbortError' || error instanceof RangeBudgetError) throw error;
        unresolved(source.id, error instanceof Error ? error.message : String(error));
      }
    }
    check(); result.status = result.unresolved.length ? 'partial' : 'complete';
  } catch (error) {
    result.status = (error as Error)?.name === 'AbortError' ? 'cancelled' : result.hits.length || result.checkedTargets ? 'partial' : 'failed';
    for (const source of input.sources) if (!completed.has(source.id)) unresolved(source.id, error instanceof Error ? error.message : String(error));
    if (!input.sources.length) unresolved('__job__', error instanceof Error ? error.message : String(error));
  }
  result.verdict = result.hits.length ? 'collision' : result.status === 'complete' ? 'clear' : 'unknown';
  result.stats.milliseconds = performance.now() - started; return result;
}
