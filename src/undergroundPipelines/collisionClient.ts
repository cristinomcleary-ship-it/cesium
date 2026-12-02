import { inspectPipelineCollisionInput, pipelineCollisionLimits } from './collisionGeometry';
import type { PipelineCollisionInput, PipelineCollisionResult, PipelineCollisionRunOptions } from './collisionTypes';

type Operation = { id: number; controller: AbortController; worker?: Worker; reject?: (error: Error) => void };
const cancelled = () => new DOMException('管线碰撞检测已取消或被新任务替代。', 'AbortError');
function failed(input: PipelineCollisionInput, error: unknown): PipelineCollisionResult {
  const reason = error instanceof Error ? error.message : String(error), unresolved = [...(input.unresolved ?? [])];
  for (const source of input.sources) if (!unresolved.some(item => item.sourceId === source.id)) unresolved.push({ sourceId: source.id, reason });
  if (!input.sources.length) unresolved.push({ sourceId: '__job__', reason });
  return { status: 'failed', verdict: 'unknown', checkedTargets: 0, totalTargets: input.totalTargets ?? input.sources.length + (input.unresolved?.length ?? 0), unresolved, hits: [],
    stats: { sourceBoxes: 0, testedBoxes: 0, inputBytes: 0, estimatedBytes: 0, checks: 0, milliseconds: 0 } };
}

/** Per-run owned metadata snapshots; no model buffers or contact work leases. */
export class PipelineCollisionClient {
  private active?: Operation;
  private sequence = 0;
  private disposed = false;

  private abort(operation: Operation, error: Error = cancelled()): void {
    operation.controller.abort(error); operation.worker?.terminate(); operation.worker = undefined; operation.reject?.(error);
  }
  async run(input: PipelineCollisionInput, options: PipelineCollisionRunOptions = {}): Promise<PipelineCollisionResult> {
    if (this.disposed) throw new Error('管线碰撞客户端已释放。');
    if (options.signal?.aborted) throw cancelled();
    if (this.active) this.abort(this.active);
    const operation: Operation = { id: ++this.sequence, controller: new AbortController() };
    this.active = operation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => this.abort(operation);
    const check = () => { if (operation.controller.signal.aborted) throw operation.controller.signal.reason; if (this.active !== operation || this.disposed) throw cancelled(); };
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      const inspected = inspectPipelineCollisionInput(input), limits = pipelineCollisionLimits(input.limits);
      timer = setTimeout(() => this.abort(operation, new Error('管线范围检查超过时间预算；未完成范围不能判为不重叠。')), limits.timeoutMs);
      if (typeof Worker === 'undefined') throw new Error('当前环境不支持范围检查 Worker；未在主线程执行范围配对计算。');
      options.onProgress?.({ phase: 'queued', message: '准备管线与模型范围检查…', checkedTargets: 0, totalTargets: inspected.totalTargets });
      check();
      // The progress callback may mutate input; enforce budgets before copying.
      inspectPipelineCollisionInput(input);
      const snapshot: PipelineCollisionInput = { worldToLocal: [...input.worldToLocal], totalTargets: input.totalTargets, limits: { ...input.limits },
        segments: input.segments.map(s => ({ ...s, a: [...s.a], b: [...s.b] })), unresolved: input.unresolved?.map(u => ({ ...u })),
        sources: input.sources.map(s => ({ id: s.id, name: s.name, precision: s.precision, warnings: s.warnings ? [...s.warnings] : undefined,
          boxes: s.boxes.map(b => ({ id: b.id, bounds: [...b.bounds], boxToWorld: [...b.boxToWorld] })) })) };
      check();
      const result = await new Promise<PipelineCollisionResult>((resolve, reject) => {
        operation.reject = reject;
        const worker = new Worker(new URL('./collision.worker.ts', import.meta.url), { type: 'module' }); operation.worker = worker;
        worker.onmessage = event => {
          if (this.active !== operation || operation.worker !== worker || operation.controller.signal.aborted || event.data?.id !== operation.id) return;
          try {
            const data = event.data;
            if (data.kind === 'progress') options.onProgress?.(data.progress);
            else if (data.kind === 'result') resolve(data.result);
            else if (data.kind === 'error') reject(new Error(String(data.message)));
          } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
        };
        worker.onerror = event => { event.preventDefault(); if (this.active === operation) reject(new Error(`管线碰撞 Worker 失败：${event.message}`)); };
        worker.onmessageerror = () => { if (this.active === operation) reject(new Error('管线碰撞 Worker 结果解码失败。')); };
        worker.postMessage({ id: operation.id, input: snapshot });
      });
      check(); return result;
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') throw error;
      return failed(input, error);
    } finally {
      clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
      operation.worker?.terminate(); operation.worker = undefined; operation.reject = undefined;
      if (this.active === operation) this.active = undefined;
    }
  }
  dispose(): void { if (this.disposed) return; this.disposed = true; if (this.active) this.abort(this.active); }
}
