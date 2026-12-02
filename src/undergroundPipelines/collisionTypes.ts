/** Collision means overlap with conservative model ranges, never verified material contact. */
export type PipelineCollisionPoint = [number, number, number];
export type PipelineCollisionBounds = [number, number, number, number, number, number];
export type PipelineCollisionSegment = { id: string; a: PipelineCollisionPoint; b: PipelineCollisionPoint; radius: number };
export type PipelineCollisionBox = { id?: string; bounds: readonly number[]; boxToWorld: readonly number[] };
export type PipelineCollisionSource = {
  id: string; name: string; boxes: PipelineCollisionBox[];
  precision?: 'primitive-bounds' | 'model-bounds'; warnings?: string[];
};
export type PipelineCollisionUnresolved = { sourceId: string; reason: string };
export type PipelineCollisionLimits = {
  maxSources: number; maxSegments: number; maxBoxes: number;
  maxInputBytes: number; maxEstimatedBytes: number; maxChecks: number; maxHits: number; timeoutMs: number;
};
export const PIPELINE_COLLISION_LIMITS: Readonly<PipelineCollisionLimits> = Object.freeze({
  maxSources: 128, maxSegments: 4096, maxBoxes: 100_000,
  maxInputBytes: 64 * 1024 * 1024, maxEstimatedBytes: 256 * 1024 * 1024,
  maxChecks: 2_000_000, maxHits: 10_000, timeoutMs: 30_000,
});
export type PipelineCollisionInput = {
  segments: PipelineCollisionSegment[]; sources: PipelineCollisionSource[];
  /** ECEF -> orthonormal local metric frame, column-major. Pipe radii stay in metres. */
  worldToLocal: readonly number[];
  unresolved?: PipelineCollisionUnresolved[]; totalTargets?: number;
  limits?: Partial<PipelineCollisionLimits>;
};
export type PipelineCollisionHit = {
  sourceId: string; sourceName: string; segmentId: string; boxId?: string;
  /** Local metric witnesses on the pipe and its conservative model range. */
  pointOnCenterline: PipelineCollisionPoint; pointOnPipe: PipelineCollisionPoint; pointOnObstacle: PipelineCollisionPoint;
  distanceMeters: number; radiusMeters: number;
  relation: 'range-overlap'; geometryMode: 'model-range';
};
export type PipelineCollisionStats = {
  sourceBoxes: number; testedBoxes: number; inputBytes: number; estimatedBytes: number;
  checks: number; milliseconds: number;
};
export type PipelineCollisionResult = {
  status: 'complete' | 'partial' | 'cancelled' | 'failed';
  /** clear only means no overlap with the supplied model ranges. */
  verdict: 'collision' | 'clear' | 'unknown'; hits: PipelineCollisionHit[];
  checkedTargets: number; totalTargets: number; unresolved: PipelineCollisionUnresolved[];
  warnings?: PipelineCollisionUnresolved[];
  stats: PipelineCollisionStats;
};
export type PipelineCollisionProgress = { phase: 'queued' | 'geometry' | 'query'; message: string; sourceId?: string; checkedTargets: number; totalTargets: number };
export type PipelineCollisionRunOptions = { signal?: AbortSignal; onProgress?: (progress: PipelineCollisionProgress) => void };
