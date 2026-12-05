import { CallbackProperty, Cartesian2, Cartesian3, Color, HorizontalOrigin, SceneTransforms, VerticalOrigin, type BillboardGraphics, type Viewer } from 'cesium';
import { RAIL_SAFETY_CONSTRUCTION_LABELS, RAIL_SAFETY_DECLARED_CONSTRUCTION_LABELS } from './railSafetyTypes';
import type { RailSafetyMachineResult } from './railSafetyScene';

const ink = '#f3f8fa', body = '#d1dfe6', coral = '#ff9989', surface = '#152935';
const ringImage = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 48 48"><circle cx="24" cy="24" r="21.5" fill="#ff705e" fill-opacity=".06" stroke="#623338" stroke-width="3.4"/><circle cx="24" cy="24" r="21.5" fill="none" stroke="#ffb09c" stroke-width="1.8"/></svg>');

export function alarmRipple(index: number, reduced: boolean): BillboardGraphics.ConstructorOptions {
  const phase = () => reduced ? 0.30 + index * 0.48 : (Date.now() / 2400 + index * 0.5) % 1;
  const scale = () => 0.18 + phase() * 0.94;
  const tint = (result?: Color) => Color.fromAlpha(Color.WHITE, reduced ? 0.72 : 0.98 * (1 - phase() ** 2), result);
  return { image: ringImage, width: 60, height: 60, disableDepthTestDistance: Infinity,
    scale: reduced ? scale() : new CallbackProperty(scale, false),
    color: reduced ? tint() : new CallbackProperty((_time, result) => tint(result), false) };
}

export function alarmContent(result: RailSafetyMachineResult) {
  const groups = new Map<string, string[]>();
  const declared = result.declaredClass ? '申报' + RAIL_SAFETY_DECLARED_CONSTRUCTION_LABELS[result.declaredClass] : '';
  for (const alarm of result.alarms) {
    const category = alarm.classification && RAIL_SAFETY_CONSTRUCTION_LABELS[alarm.classification];
    const title = category ? category + '报警' : alarm.kind === 'activity' ? '活动范围越界报警' : '施工范围报警';
    const reasons = groups.get(title) ?? [];
    reasons.push(alarm.message);
    groups.set(title, reasons);
  }
  const name = result.resourceName;
  const text = ['警报 · ' + name, ...Array.from(groups, ([title, reasons]) => '【' + title + '】\n' + reasons.join('\n'))].join('\n');
  return { name, declared, groups, text };
}

type Content = ReturnType<typeof alarmContent>;
type Card = { image: string; width: number; height: number };
const fonts = '"Noto Sans SC", "Microsoft YaHei", sans-serif';
const pad = 13;

/** Preserve line breaks and whole code points. The rendered card supplies its actual glyph widths. */
export function wrapRailSafetyAlarmText(text: string, maxWidth = 28,
  measure: (char: string) => number = char => /[\u0000-\u00ff]/.test(char) ? 0.55 : 1): string {
  const lines: string[] = [];
  let line = '', lineWidth = 0;
  for (const char of text) {
    const width = measure(char);
    if (char === '\n' || (line && lineWidth + width > maxWidth)) {
      lines.push(line); line = ''; lineWidth = 0;
    }
    if (char !== '\n') { line += char; lineWidth += width; }
  }
  lines.push(line);
  return lines.join('\n');
}

/** Rasterize only on a content, font or size change. The same texture also appears in scene recordings. */
function drawCard(content: Content, width: number, maxHeight: number, fontReady: boolean): Card {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = (weight: number, size: number) => weight + ' ' + size + 'px ' + (fontReady ? fonts : '"Microsoft YaHei", sans-serif');
  const rows: Array<{ text: string; x: number; y: number; font: string; color: string }> = [];
  let y = 10;
  function add(text: string, x: number, right: number, weight: number, size: number, leading: number, color: string) {
    ctx.font = font(weight, size);
    for (const line of wrapRailSafetyAlarmText(text, width - x - right, char => ctx.measureText(char).width).split('\n')) {
      rows.push({ text: line, x, y, font: ctx.font, color }); y += leading;
    }
  }
  // Keep the declaration with the machine, so it needn't be repeated in each classification reason.
  ctx.font = font(400, 11);
  const metaWidth = content.declared ? Math.ceil(ctx.measureText(content.declared).width) + 12 : 0;
  ctx.font = font(650, 15);
  const stacked = ctx.measureText(content.name).width + metaWidth > width - 2 * pad - 21;
  add(content.name, pad + 21, pad + (stacked ? 0 : metaWidth), 650, 15, 20, ink);
  if (content.declared && stacked) add(content.declared, pad + 21, pad, 400, 11, 15, body);
  else if (content.declared) rows.push({ text: content.declared, x: width - pad - metaWidth + 12, y: 13, font: font(400, 11), color: body });
  const divider = y + 5;
  y += 14;
  const groupStart = rows.length;
  for (const [title, reasons] of content.groups) {
    add(title, pad, pad, 600, 13, 19, coral);
    for (const reason of reasons) {
      const lead = content.declared + '，当前范围已触及' + title.slice(0, -2) + '：';
      add(reason.startsWith(lead) ? reason.slice(lead.length) : reason, pad, pad, 400, 13, 19, body);
    }
    y += 6;
  }
  // In shallow map panes keep every alarm category visible before the detailed reasons.
  const overflow = y + 3 > maxHeight;
  if (overflow) {
    rows.length = groupStart; y = divider + 9;
    add([...content.groups.keys()].join(' · '), pad, pad, 600, 13, 19, coral);
    y += 4;
    add('完整报警原因见机械管控面板', pad, pad, 400, 12, 18, body);
  }
  const height = Math.min(y + 5, maxHeight);
  canvas.width = width * 2; canvas.height = height * 2;
  ctx.scale(2, 2);
  ctx.fillStyle = surface;
  ctx.beginPath(); ctx.roundRect(0.5, 0.5, width - 1, height - 1, 9); ctx.fill();
  ctx.strokeStyle = '#62757e'; ctx.lineWidth = 1; ctx.stroke();
  ctx.strokeStyle = '#415660';
  ctx.beginPath(); ctx.moveTo(pad, divider + 0.5); ctx.lineTo(width - pad, divider + 0.5); ctx.stroke();
  // A warning triangle keeps the alarm recognizable independently of its hue.
  ctx.beginPath(); ctx.moveTo(pad + 7, 12); ctx.lineTo(pad + 14, 25); ctx.lineTo(pad, 25); ctx.closePath();
  ctx.strokeStyle = coral; ctx.lineJoin = 'round'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.fillStyle = coral; ctx.fillRect(pad + 6.25, 16, 1.5, 4.5); ctx.fillRect(pad + 6.25, 22, 1.5, 1.5);
  ctx.textBaseline = 'top';
  for (const row of rows) {
    ctx.font = row.font; ctx.fillStyle = row.color; ctx.fillText(row.text, row.x, row.y);
  }
  // A stable image URL lets Cesium reuse its atlas entry when the same alarm returns.
  return { image: canvas.toDataURL(), width, height };
}

export class MachineAlarmCards {
  private readonly cache = new Map<string, Card>();
  private bounds?: { w: number; h: number; presentation: boolean; left: number; right: number; top: number; bottom: number };

  private mapBounds(viewer: Viewer) {
    const canvas = viewer.canvas, w = canvas.clientWidth, h = canvas.clientHeight;
    const presentation = document.body.classList.contains('scene-presentation-open');
    if (this.bounds?.w === w && this.bounds.h === h && this.bounds.presentation === presentation) return this.bounds;
    const bounds = { w, h, presentation, left: 8, right: w - 8, top: 8, bottom: h - 8 };
    // On phones the workbench shares the map with two top toolbars and a bottom coordinate readout.
    // Measure them once per layout rather than querying their screen rectangles every frame.
    if (!presentation && w <= 600) {
      const viewport = canvas.closest('.viewport'), rect = canvas.getBoundingClientRect();
      const toolbar = viewport?.querySelector('.cesium-viewer-toolbar')?.getBoundingClientRect();
      const controls = viewport?.querySelector('.map-controls')?.getBoundingClientRect();
      const coords = viewport?.querySelector('#coords')?.getBoundingClientRect();
      if (controls?.height) bounds.top = Math.max(bounds.top, controls.bottom - rect.top + 6);
      if (coords?.height) bounds.bottom = Math.min(bounds.bottom, coords.top - rect.top - 6);
      if (toolbar?.width && toolbar.height) {
        const leftOfToolbar = toolbar.left - rect.left - 6;
        if (leftOfToolbar >= 168) bounds.right = Math.min(bounds.right, leftOfToolbar);
        else if (bounds.bottom - (toolbar.bottom - rect.top) >= 100) bounds.top = Math.max(bounds.top, toolbar.bottom - rect.top + 6);
      }
    }
    this.bounds = bounds;
    return bounds;
  }

  billboard(viewer: Viewer, position: Cartesian3, content: Content, fontReady: boolean, projectionLabel?: Cartesian3): BillboardGraphics.ConstructorOptions {
    let lastWidth = 0, lastHeight = 0, card: Card;
    const cardForViewport = () => {
      const bounds = this.mapBounds(viewer);
      // Quantize constrained sizes so dragging a pane doesn't produce a texture for each pixel.
      const width = Math.max(144, Math.min(272, Math.floor((bounds.right - bounds.left) / 16) * 16));
      const height = Math.max(80, Math.min(560, Math.floor((bounds.bottom - bounds.top) / 16) * 16));
      if (width !== lastWidth || height !== lastHeight || !card) {
        const key = JSON.stringify([content.text, content.declared, fontReady, width, height]);
        let cached = this.cache.get(key);
        if (!cached) {
          cached = drawCard(content, width, height, fontReady);
          if (this.cache.size >= 48) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(key, cached);
        }
        card = cached; lastWidth = width; lastHeight = height;
      }
      return card;
    };
    const screen = new Cartesian2(), projectionScreen = new Cartesian2();
    return { image: new CallbackProperty(() => cardForViewport().image, false),
      width: new CallbackProperty(() => cardForViewport().width, false), height: new CallbackProperty(() => cardForViewport().height, false),
      horizontalOrigin: HorizontalOrigin.LEFT, verticalOrigin: VerticalOrigin.TOP, disableDepthTestDistance: Infinity,
      pixelOffset: new CallbackProperty((_time, result = new Cartesian2()) => {
        const point = SceneTransforms.worldToWindowCoordinates(viewer.scene, position, screen);
        if (!point) return Cartesian2.fromElements(0, 0, result);
        const { width, height } = cardForViewport();
        const bounds = this.mapBounds(viewer);
        const projected = projectionLabel && SceneTransforms.worldToWindowCoordinates(viewer.scene, projectionLabel, projectionScreen);
        const rightFits = point.x + 28 + width <= bounds.right;
        const leftFits = point.x - width - 28 >= bounds.left;
        // Leave the farthest-projection measurement visible on its own side of the machine.
        const preferLeft = projected ? projected.x > point.x : point.x > (bounds.left + bounds.right) / 2;
        const x = rightFits && !(leftFits && preferLeft) ? point.x + 28 : point.x - width - 28;
        const y = point.y - height - 16 >= bounds.top ? point.y - height - 16 : point.y + 16;
        return Cartesian2.fromElements(Math.max(bounds.left, Math.min(bounds.right - width, x)) - point.x,
          Math.max(bounds.top, Math.min(bounds.bottom - height, y)) - point.y, result);
      }, false),
      show: new CallbackProperty(() => {
        const point = SceneTransforms.worldToWindowCoordinates(viewer.scene, position, screen);
        return !!point && point.x >= 0 && point.y >= 0 && point.x <= viewer.canvas.clientWidth && point.y <= viewer.canvas.clientHeight
          && Cartesian3.dot(Cartesian3.subtract(position, viewer.camera.positionWC, delta), viewer.camera.directionWC) > 0;
      }, false),
    };
  }
}

const delta = new Cartesian3();
