/** Shared wire contracts. Construction state never replaces engineering visibility/occlusion flags. */
export const ENGINEERING_PROGRESS_API = '/__management/engineering-progress';
export type ConstructionStatus = 'pending' | 'inProgress' | 'completed';
export type ProgressSelector = { kind: 'all' } | { kind: 'components'; ids: string[] } | { kind: 'group' | 'unit' | 'type'; id: string };
export type ProgressCounts = { pending: number; inProgress: number; completed: number; total: number };
export type EngineeringProgressScope = {
  scopeId: string; projectId: string; canonicalLibraryRecordId: string; assetFingerprint: string;
  modelRevision: string; catalogSha256: string; modelSha256: string; indexSha256: string;
  orderFingerprint: string; memberDigest: string; componentCount: number; referenceCount: number;
  timezone: string; registeredAt: string; coverageStartDate: string; scopeRevision: number;
};
export type EngineeringInstanceBinding = {
  projectId: string; libraryRecordId: string; scopeId: string; assetFingerprint: string;
  modelSha256: string; unitId: string | null; revision: number; registeredAt: string;
};
export type ProgressComponentState = {
  componentId: string; status: ConstructionStatus; revision: number; source: 'default' | 'event';
  updatedAt?: string; lastEventId?: string;
};
export type ProgressState = { scope: EngineeringProgressScope; components: ProgressComponentState[]; counts: ProgressCounts };
export type ProgressWriteContext = { projectId: string; scopeId: string; assetFingerprint: string; idempotencyKey: string };
export type RegisterProgressScopeRequest = {
  projectId: string; libraryRecordId: string; assetFingerprint: string; idempotencyKey: string;
  scopeId?: string; expectedScopeRevision?: number;
};
export type SetProgressRequest = ProgressWriteContext & {
  type: 'componentProgress.set'; expectedScopeRevision: number; selector: ProgressSelector;
  status: ConstructionStatus; expectedComponentRevisions?: Record<string, number>; reason?: string;
};
export type ProgressOperationResult = {
  operationId: string; scopeRevision: number; changedCount: number; noOp: boolean; state: ProgressState;
};
export type ProgressCorrectionRequest = Omit<SetProgressRequest, 'type'> & {
  effectiveDate: string; expectedSnapshotRevision: number; reason: string;
};
export type ProgressEvent = {
  eventId: string; eventSeq: number; operationId: string; scopeId: string; assetFingerprint: string;
  componentId: string; previousStatus: ConstructionStatus; newStatus: ConstructionStatus;
  beforeRevision: number; afterRevision: number; recordedAt: string; effectiveAt: string;
  effectiveDate: string; actorId: string; reason: string; kind: 'set' | 'correction'; supersedes?: string;
};
export type ProgressSnapshot = {
  snapshotId: string; projectId: string; businessDate: string; snapshotRevision: number; timezone: string;
  mode: 'normal' | 'backfill' | 'corrected'; view: 'original' | 'corrected'; knowledgeCutoffSeq: number;
  createdAt: string; scopes: ProgressState[]; memberCount: number; checksum: string;
  algorithmVersion: 1; supersedesSnapshotId?: string;
};
export type HologramResource = {
  resourceId: string; projectId: string; scopeId: string; assetFingerprint: string; unitId: string;
  componentIds: string[]; sourceModelRevision: string; modelUrl: string; structureUrl: string;
  modelSha256: string; structureSha256: string; revision: number; updatedAt: string; updatedBy: string;
};
export type HologramDisplayValue = {
  mode: 'overlay' | 'exploded'; opacity: number; wireframe: boolean; direction: [number, number, number];
  distance: number; level: 'whole' | 'component'; visible: boolean;
  step?: number; componentId?: string; rotation?: [number, number, number]; scale?: number; hiddenComponentIds?: string[];
};
export type HologramDisplayConfig = {
  resourceId: string; projectId: string; scopeId: string; assetFingerprint: string; value: HologramDisplayValue;
  revision: number; updatedAt: string; updatedBy: string;
};
export type DimensionUnit = 'm' | 'cm' | 'mm';
export type DimensionAnnotationValue = {
  displayValue: number | null; text?: string; unit: DimensionUnit; prefix?: string; suffix?: string;
  anchor: [number, number, number]; offset: [number, number, number]; leader: boolean; visible: boolean;
  deleted?: boolean; leaderEnd?: [number, number, number];
  automatic?: { value: number; unit: DimensionUnit; method: string; geometryVersion: string };
  design?: { value: number; unit: DimensionUnit; source: string; verified: boolean };
};
export type DimensionAnnotation = {
  annotationId: string; projectId: string; scopeId: string; assetFingerprint: string; componentId: string;
  measurementKey: string; value: DimensionAnnotationValue; revision: number; updatedAt: string; updatedBy: string;
};

export type ProgressCapabilities = { read: boolean; register: boolean; write: boolean; correct: boolean; hologramWrite: boolean };
export type ProgressScopesResponse = { available: boolean; initialized?: boolean; scopes: EngineeringProgressScope[]; bindings: EngineeringInstanceBinding[]; capabilities: ProgressCapabilities; businessToday: string; timezone: string };
export type ProgressStateResponse = ProgressState & { businessToday: string; timezone: string };
export type ProgressCommandResponse = ProgressOperationResult;
export type ProgressSnapshotSummary = Omit<ProgressSnapshot, 'scopes'> & { scopeIds: string[] };
export type ProgressSnapshotsResponse = { snapshots: ProgressSnapshotSummary[]; businessToday: string; timezone: string; view: 'original' | 'corrected' };
export type RegisterProgressScopeResponse = { scope: EngineeringProgressScope; binding: EngineeringInstanceBinding; operationId: string };