import { assertPipelineProject, validatePipelineList, validatePipelinePlan } from './definition.ts';
import type { PipelineListResponse, PipelineMutation, PipelinePlan } from './types.ts';

export class PipelineRequestError extends Error {
  constructor(message: string, readonly status: number, readonly current?: PipelinePlan) { super(message); }
}
export class PipelineStore {
  constructor(private readonly request: typeof fetch = (...args) => globalThis.fetch(...args)) {}
  private async call(value: string | PipelineMutation, signal?: AbortSignal): Promise<unknown> {
    const response = await this.request(typeof value === 'string' ? `/__underground-pipelines?projectId=${encodeURIComponent(value)}` : '/__underground-pipelines', {
      method: typeof value === 'string' ? 'GET' : 'POST', cache: 'no-store', signal,
      headers: { 'X-Cesium-Library': '1', ...(typeof value === 'string' ? {} : { 'Content-Type': 'application/json' }) },
      ...(typeof value === 'string' ? {} : { body: JSON.stringify(value) }),
    });
    const body = await response.json().catch(() => ({ error: '管线服务没有返回有效记录' })) as { error?: unknown; current?: unknown };
    if (!response.ok || body.error) {
      let current: PipelinePlan | undefined; try { if (body.current) current = validatePipelinePlan(body.current); } catch { /* Invalid error metadata cannot overwrite a draft. */ }
      throw new PipelineRequestError(typeof body.error === 'string' ? body.error : '管线读写失败，当前草稿保留', response.status, current);
    }
    return body;
  }
  async list(projectId: string, signal?: AbortSignal): Promise<PipelineListResponse> { assertPipelineProject(projectId); return validatePipelineList(await this.call(projectId, signal)); }
  async upsert(projectId: string, plan: PipelinePlan, expectedRevision: number, signal?: AbortSignal): Promise<PipelinePlan> {
    assertPipelineProject(projectId); const valid = validatePipelinePlan(plan);
    const result = await this.call({ operation: 'upsert', projectId, expectedRevision, plan: valid }, signal) as { plan?: unknown };
    return validatePipelinePlan(result.plan);
  }
  async remove(projectId: string, id: string, expectedRevision: number, signal?: AbortSignal): Promise<void> {
    assertPipelineProject(projectId); const result = await this.call({ operation: 'delete', projectId, id, expectedRevision }, signal) as { ok?: unknown };
    if (result.ok !== true) throw new PipelineRequestError('管线删除未确认，原记录保留', 500);
  }
}
export const pipelineStore = new PipelineStore();
