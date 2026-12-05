export type CameraWindowRect = { x: number; y: number; width: number; height: number };
export type CameraWindowSize = { width: number; height: number };

const center: CameraWindowRect = { x: .25, y: .25, width: .5, height: .5 };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function constrainCameraWindow(rect: CameraWindowRect, host: CameraWindowSize): CameraWindowRect {
  const width = clamp(rect.width, Math.min(.45, 150 / host.width), 1);
  const height = clamp(rect.height, Math.min(.45, 90 / host.height), 1);
  return { x: clamp(rect.x, 0, 1 - width), y: clamp(rect.y, 0, 1 - height), width, height };
}

function overlapArea(a: CameraWindowRect, b: CameraWindowRect) {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
}

/** Up to four sources share the local relay. Respect user-positioned windows first. */
export function arrangeCameraWindows(saved: readonly (CameraWindowRect | undefined)[], host: CameraWindowSize): CameraWindowRect[] {
  if (saved.length === 1) return [constrainCameraWindow(saved[0] ?? center, host)];
  const columns = saved.length === 2 && host.height > host.width ? 1 : 2;
  const rows = Math.ceil(saved.length / columns);
  const gapX = Math.min(.04, 8 / host.width), gapY = Math.min(.04, 8 / host.height);
  const width = columns === 1 ? .5 : (1 - gapX) / 2;
  const height = rows <= 1 ? .5 : (1 - (rows - 1) * gapY) / rows;
  const slots = Array.from({ length: rows * columns }, (_, index) => ({
    x: columns === 1 ? .25 : (index % columns) * (width + gapX),
    y: rows <= 1 ? .25 : Math.floor(index / columns) * (height + gapY),
    width, height,
  }));
  const overrides = saved.map(rect => rect && constrainCameraWindow(rect, host));
  const occupied = overrides.filter((rect): rect is CameraWindowRect => rect !== undefined);
  // Corners also allow an automatic window to sit above/below a manually placed one.
  if (occupied.length) {
    for (const x of [0, 1 - width]) for (const y of [0, 1 - height]) slots.push({ x, y, width, height });
  }
  return overrides.map(rect => {
    if (rect) return rect;
    let best = slots[0], leastOverlap = Infinity;
    for (const candidate of slots) {
      const overlap = occupied.reduce((area, other) => area + overlapArea(candidate, other), 0);
      if (overlap < leastOverlap) { best = candidate; leastOverlap = overlap; }
      if (overlap === 0) break;
    }
    occupied.push(best);
    return { ...best };
  });
}
