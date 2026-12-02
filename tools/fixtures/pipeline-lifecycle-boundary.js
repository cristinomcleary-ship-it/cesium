// Synthetic async/GPU ports only. Production controller, panel and validation are unchanged.
export const control = window.__pipelineBoundary = {};
export class PipelineScene {
  constructor() { this.nodes = new Map(); this.visible = new Map(); this.suspensions = 0; control.scene = this; }
  canFit() { return true; }
  put(node) { this.nodes.get(node.key)?.primitive.destroy(); this.nodes.set(node.key, node); }
  remove(key) { this.nodes.get(key)?.primitive.destroy(); this.nodes.delete(key); }
  setVisible(key, value) { this.visible.set(key, value); }
  setXray(value) { this.xray = value; }
  locate(key) { control.located = key; }
  suspend() { this.suspensions++; let released = false; return () => { if (!released) { released = true; this.suspensions--; } }; }
  clear() { for (const key of [...this.nodes.keys()]) this.remove(key); }
  destroy() { this.clear(); }
}
export function syntheticNode(plan, key) {
  return { key, plan, vertices: 100, primitive: { destroyed: false, destroy() { this.destroyed = true; }, isDestroyed() { return this.destroyed; } } };
}
export async function preparePipelineNode(plan, key, signal) {
  control.prepares.push({ plan, key, signal });
  return control.prepare ? control.prepare(plan, key, signal) : syntheticNode(plan, key);
}
export function readRuntimePipelineBounds(model, options) { control.reads.push({ model, options }); return control.read(model, options); }
export class PipelineCollisionClient {
  run(input, options) { control.checks.push({ input, options }); return control.collide(input, options); }
  dispose() { control.disposed = true; }
}
