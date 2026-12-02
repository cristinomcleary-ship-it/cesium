import { detectPipelineCollisions } from './collisionGeometry';
import type { PipelineCollisionInput } from './collisionTypes';

const worker = self as unknown as { onmessage: (event: MessageEvent<{ id: number; input: PipelineCollisionInput }>) => void; postMessage(value: unknown): void };
worker.onmessage = event => {
  const { id, input } = event.data;
  try {
    const result = detectPipelineCollisions(input, { onProgress: progress => worker.postMessage({ kind: 'progress', id, progress }) });
    worker.postMessage({ kind: 'result', id, result });
  } catch (error) { worker.postMessage({ kind: 'error', id, message: error instanceof Error ? error.message : String(error) }); }
};
