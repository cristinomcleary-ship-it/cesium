import type { PlanningCadCoordinates, PlanningCadFeature } from '../temporaryWorksCad';

export type PipelinePoint = { longitude: number; latitude: number; height: number };
export type PipelineReference = PipelinePoint & {
  modelId: string; modelName: string; transform: number[]; pickedAt: string;
};
export type PipelineSource = {
  fileName: string; sha256: string; parserVersion: 1; feature: PlanningCadFeature;
};
export type PipelinePlan = {
  version: 1; id: string; projectId: string; revision: number; name: string;
  source: PipelineSource; coordinates: PlanningCadCoordinates; reference: PipelineReference;
  diameterMm: number; coverDepth: number; color: string;
  /** Ellipsoidal centerline heights; fixed crown level, independent of terrain. */
  path: PipelinePoint[]; createdAt: string; updatedAt: string;
};
export type PipelineDraft = {
  name: string; diameterMm: number; coverDepth: number; color: string;
  source?: PipelineSource; coordinates?: PlanningCadCoordinates; reference?: PipelineReference;
};
export type PipelineContext = { projectId: string; actorId: string; canEdit: boolean };
export type PipelineListResponse = { version: 1; projectId: string; plans: PipelinePlan[] };
export type PipelineMutation =
  | { operation: 'upsert'; projectId: string; expectedRevision: number; plan: PipelinePlan }
  | { operation: 'delete'; projectId: string; expectedRevision: number; id: string };
export const PIPELINE_LIMITS = Object.freeze({
  plans: 128, sourcePoints: 2048, pathPoints: 4096, totalPathPoints: 65536,
  maxLengthMeters: 20000, maxSegmentMeters: 10, minDiameterMm: 1, maxDiameterMm: 10000,
  maxCoverDepth: 100, fileBytes: 80 * 1024 * 1024, documentBytes: 16 * 1024 * 1024,
  importFeatures: 50000, importPoints: 500000,
});
