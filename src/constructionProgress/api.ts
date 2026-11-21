import { ENGINEERING_PROGRESS_API, type ProgressCommandResponse, type ProgressCorrectionRequest, type ProgressEvent, type ProgressScopesResponse, type ProgressSnapshot, type ProgressSnapshotsResponse, type ProgressStateResponse, type RegisterProgressScopeRequest, type RegisterProgressScopeResponse, type SetProgressRequest } from './types';

export type ProgressSnapshotJob = { id:string; businessDate:string; view:'original'|'corrected'; state:'pending'|'complete'|'failed'; attempts:number; nextAttemptAt:string; error:string|null };
export class ProgressApiError extends Error {
  constructor(message: string, readonly status: number, readonly details?: unknown) { super(message); this.name = 'ProgressApiError'; }
}
const document = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const nonnegativeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
/** A successful transport may still have lost its committed result; never acknowledge an incomplete document. */
function commandResult(value: unknown, request: SetProgressRequest | ProgressCorrectionRequest): ProgressCommandResponse {
  const result = document(value) ? value : undefined;
  const state = document(result?.state) ? result.state : undefined;
  const scope = document(state?.scope) ? state.scope : undefined;
  const counts = document(state?.counts) ? state.counts : undefined;
  const components = Array.isArray(state?.components) ? state.components : undefined;
  const valid = result && typeof result.operationId === 'string' && result.operationId.trim().length > 0
    && nonnegativeInteger(result.scopeRevision) && nonnegativeInteger(result.changedCount) && typeof result.noOp === 'boolean'
    && scope && scope.scopeId === request.scopeId && scope.projectId === request.projectId && scope.assetFingerprint === request.assetFingerprint
    && typeof scope.modelRevision === 'string' && scope.modelRevision.length > 0 && scope.scopeRevision === result.scopeRevision
    && components && scope.componentCount === components.length && result.changedCount <= components.length && result.noOp === (result.changedCount === 0)
    && components.every(item => document(item) && typeof item.componentId === 'string' && item.componentId.length > 0
      && ['pending', 'inProgress', 'completed'].includes(String(item.status)) && nonnegativeInteger(item.revision) && ['default', 'event'].includes(String(item.source)))
    && counts && nonnegativeInteger(counts.pending) && nonnegativeInteger(counts.inProgress) && nonnegativeInteger(counts.completed)
    && counts.total === components.length && counts.pending + counts.inProgress + counts.completed === counts.total;
  if (!valid) throw new ProgressApiError('工程业务服务返回无效响应（200）：操作结果或状态结构不完整，请使用原请求重试确认', 200);
  return value as ProgressCommandResponse;
}
/** Same-origin authenticated requests. No production data is ever copied into browser storage. */
export class ConstructionProgressApi {
  constructor(readonly projectId: string) {}
  async request<T>(path: string, query: Record<string, string | undefined> = {}, body?: unknown, signal?: AbortSignal): Promise<T> {
    const search = new URLSearchParams({ projectId: this.projectId });
    for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, value);
    const response = await fetch(`${ENGINEERING_PROGRESS_API}${path}?${search}`, { method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin', cache: 'no-store', signal,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json', 'X-Cesium-Library': '1' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let data: unknown;
    try { data = await response.json(); } catch { throw new ProgressApiError(`工程业务服务返回无效响应（${response.status}）`, response.status); }
    if (!response.ok) {
      const value = data as { message?: unknown; error?: unknown };
      throw new ProgressApiError(typeof value.message === 'string' ? value.message : typeof value.error === 'string' ? value.error : `工程业务请求失败（${response.status}）`, response.status, data);
    }
    return data as T;
  }
  scopes(signal?: AbortSignal) { return this.request<ProgressScopesResponse>('/scopes', {}, undefined, signal); }
  register(value: RegisterProgressScopeRequest, signal?: AbortSignal) { return this.request<RegisterProgressScopeResponse>('/scopes/register', {}, value, signal); }
  state(scopeId: string, signal?: AbortSignal) { return this.request<ProgressStateResponse>('/state', { scopeId }, undefined, signal); }
  async set(value: SetProgressRequest, signal?: AbortSignal) { return commandResult(await this.request<unknown>('/commands', {}, value, signal), value); }
  async correct(value: ProgressCorrectionRequest, signal?: AbortSignal) { return commandResult(await this.request<unknown>('/corrections', {}, value, signal), value); }
  snapshots(view: 'original' | 'corrected', signal?: AbortSignal) { return this.request<ProgressSnapshotsResponse>('/snapshots', { view }, undefined, signal); }
  snapshot(id: string, signal?: AbortSignal) { return this.request<ProgressSnapshot>(`/snapshots/${encodeURIComponent(id)}`, {}, undefined, signal); }
  snapshotJobs(signal?:AbortSignal){return this.request<{jobs:ProgressSnapshotJob[]}>('/snapshot-jobs',{},undefined,signal);}
  retrySnapshotJobs(reason:string,idempotencyKey:string,signal?:AbortSignal){return this.request<{operationId:string;retried:number}>('/snapshot-jobs/retry',{},{projectId:this.projectId,reason,idempotencyKey},signal);}
  history(scopeId: string, componentId?: string, businessDate?: string, signal?: AbortSignal) { return this.request<{ events: ProgressEvent[] }>('/history', { scopeId, componentId, businessDate, limit: '100' }, undefined, signal); }
}