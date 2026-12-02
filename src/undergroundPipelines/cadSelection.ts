import type { PlanningCadFeature, PlanningPoint } from '../temporaryWorksCad';

export type CadView = { x: number; y: number; scale: number; width: number; height: number };
export type CadBounds = { minX: number; minY: number; maxX: number; maxY: number };

/** Planning CAD also contains generated chains and faces; pipe selection stays on authored lines. */
export function selectablePipelineFeatures(features: readonly PlanningCadFeature[]): PlanningCadFeature[] {
  return features.filter(feature => /^(LINE|LWPOLYLINE|POLYLINE(?:2D|3D)?|ARC|CIRCLE|ELLIPSE)$/i.test(feature.sourceType)
    && feature.points.length >= (feature.closed ? 3 : 2)
    && feature.points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))
    && feature.points.some(point => point.x !== feature.points[0].x || point.y !== feature.points[0].y));
}

export function cadBounds(features: readonly PlanningCadFeature[]): CadBounds | undefined {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const feature of features) for (const point of feature.points) {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  }
  return Number.isFinite(minX + minY + maxX + maxY) ? { minX, minY, maxX, maxY } : undefined;
}

export function fitCadView(bounds: CadBounds | undefined, width: number, height: number): CadView {
  if (!bounds) return { x: 0, y: 0, scale: 1, width, height };
  const extent = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 1e-9);
  return { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, width, height,
    scale: Math.min(Math.max(1, width - 36) / Math.max(bounds.maxX - bounds.minX, extent * .02),
      Math.max(1, height - 36) / Math.max(bounds.maxY - bounds.minY, extent * .02)) };
}

export function cadToScreen(point: PlanningPoint, view: CadView): PlanningPoint {
  return { x: (point.x - view.x) * view.scale + view.width / 2, y: view.height / 2 - (point.y - view.y) * view.scale };
}
export function screenToCad(point: PlanningPoint, view: CadView): PlanningPoint {
  return { x: view.x + (point.x - view.width / 2) / view.scale, y: view.y - (point.y - view.height / 2) / view.scale };
}
export function zoomCadView(view: CadView, anchor: PlanningPoint, factor: number): CadView {
  const before = screenToCad(anchor, view);
  const next = { ...view, scale: view.scale * factor };
  if (!Number.isFinite(next.scale) || next.scale <= 0) return view;
  const after = screenToCad(anchor, next);
  next.x += before.x - after.x; next.y += before.y - after.y;
  return next;
}
function segmentDistance(point: PlanningPoint, a: PlanningPoint, b: PlanningPoint): number {
  const dx = b.x - a.x, dy = b.y - a.y, lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - a.x - dx * t, point.y - a.y - dy * t);
}

/** Constant screen-pixel tolerance: zoom never turns an empty-space click into a selection. */
export function hitCadFeature(features: readonly PlanningCadFeature[], screen: PlanningPoint, view: CadView, tolerance = 8): PlanningCadFeature | undefined {
  const point = screenToCad(screen, view);
  let nearest: PlanningCadFeature | undefined, distance = tolerance / view.scale;
  for (const feature of features) {
    for (let i = 0; i < feature.points.length - (feature.closed ? 0 : 1); i++) {
      const current = segmentDistance(point, feature.points[i], feature.points[(i + 1) % feature.points.length]);
      if (current < distance) { distance = current; nearest = feature; }
    }
  }
  return nearest;
}

/** A 2D-only view; it never installs handlers on the Cesium canvas or changes CAD coordinates. */
export class PipelineCadSelection {
  private features: PlanningCadFeature[] = [];
  private shown: PlanningCadFeature[] = [];
  private selected?: PlanningCadFeature;
  private view: CadView = { x: 0, y: 0, scale: 1, width: 300, height: 210 };
  private baseScale = 1;
  private drag?: { id: number; x: number; y: number; view: CadView; moved: boolean };
  private readonly abort = new AbortController();
  private readonly observer: ResizeObserver;
  private frame = 0;
  private disposed = false;
  private enabled = true;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly onSelect: (feature: PlanningCadFeature) => void) {
    const signal = this.abort.signal;
    canvas.addEventListener('wheel', event => {
      if (!this.shown.length) return;
      event.preventDefault();
      this.zoom(Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * .003), this.pointer(event));
    }, { signal, passive: false });
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || this.drag) return;
      this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, view: { ...this.view }, moved: false };
      canvas.setPointerCapture(event.pointerId);
    }, { signal });
    canvas.addEventListener('pointermove', event => {
      const drag = this.drag;
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (drag.moved) {
        this.view.x = drag.view.x - dx / this.view.scale; this.view.y = drag.view.y + dy / this.view.scale;
        this.schedule();
      }
    }, { signal });
    canvas.addEventListener('pointerup', event => {
      const drag = this.drag;
      if (!drag || drag.id !== event.pointerId) return;
      this.drag = undefined;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      if (!drag.moved && this.enabled) {
        const feature = hitCadFeature(this.shown, this.pointer(event), this.view);
        if (feature) this.onSelect(feature);
      }
    }, { signal });
    canvas.addEventListener('pointercancel', () => { this.drag = undefined; }, { signal });
    canvas.addEventListener('lostpointercapture', () => { this.drag = undefined; }, { signal });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
  }

  setDrawing(features: readonly PlanningCadFeature[]): void {
    this.features = selectablePipelineFeatures(features); this.shown = this.features;
    this.selected = undefined; this.fit();
  }
  setLayer(layer: string): void { this.shown = layer ? this.features.filter(feature => feature.layer === layer) : this.features; this.fit(); }
  setSelected(feature?: PlanningCadFeature): void {
    if (this.selected === feature) return;
    this.selected = feature; this.schedule();
  }
  setEnabled(enabled: boolean): void { this.enabled = enabled; }
  fit(): void {
    this.view = fitCadView(cadBounds(this.shown), this.view.width, this.view.height);
    this.baseScale = this.view.scale; this.schedule();
  }
  zoom(factor: number, anchor = { x: this.view.width / 2, y: this.view.height / 2 }): void {
    const next = Math.max(this.baseScale / 20, Math.min(this.baseScale * 200, this.view.scale * factor));
    this.view = zoomCadView(this.view, anchor, next / this.view.scale); this.schedule();
  }
  dispose(): void {
    this.disposed = true; this.abort.abort(); this.observer.disconnect();
    if (this.drag && this.canvas.hasPointerCapture(this.drag.id)) this.canvas.releasePointerCapture(this.drag.id);
    this.drag = undefined; cancelAnimationFrame(this.frame); this.frame = 0;
  }
  private pointer(event: MouseEvent): PlanningPoint {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const width = rect.width, height = rect.height, ratio = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(width * ratio); this.canvas.height = Math.round(height * ratio);
    const initial = this.view.width === 300 && this.view.height === 210;
    this.view.width = width; this.view.height = height;
    if (initial) this.fit(); else this.schedule();
  }
  private schedule(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); });
  }
  private draw(): void {
    const ctx = this.canvas.getContext('2d'); if (!ctx) return;
    const { width, height } = this.view;
    ctx.setTransform(this.canvas.width / width, 0, 0, this.canvas.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height); ctx.lineWidth = 1; ctx.strokeStyle = '#21465b';
    ctx.beginPath();
    for (let x = 0; x < width; x += 24) { ctx.moveTo(x + .5, 0); ctx.lineTo(x + .5, height); }
    for (let y = 0; y < height; y += 24) { ctx.moveTo(0, y + .5); ctx.lineTo(width, y + .5); }
    ctx.stroke();
    const line = (feature: PlanningCadFeature) => {
      ctx.beginPath();
      for (const [i, point] of feature.points.entries()) { const p = cadToScreen(point, this.view); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }
      if (feature.closed) ctx.closePath(); ctx.stroke();
    };
    ctx.strokeStyle = '#70a6bd'; ctx.lineWidth = 1.2;
    for (const feature of this.shown) line(feature);
    if (this.selected && this.shown.some(feature => feature.id === this.selected!.id)) {
      ctx.strokeStyle = '#75efff'; ctx.lineWidth = 3; line(this.selected);
      const start = cadToScreen(this.selected.points[0], this.view);
      ctx.fillStyle = '#f6cf82'; ctx.beginPath(); ctx.arc(start.x, start.y, 4, 0, Math.PI * 2); ctx.fill();
    }
    if (!this.shown.length) {
      ctx.fillStyle = '#9ebacb'; ctx.font = '12px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(this.features.length ? '此图层没有可选图线' : '导入图纸后，在此点选原图线', width / 2, height / 2);
    }
  }
}
