import { BoundingSphere } from 'cesium';

export type PresentationView = 'pipelines' | 'machinery' | 'overview';
type ViewLayer = 'photography' | 'structure' | 'machinery' | 'pipelines';

const layers: Record<PresentationView, Record<ViewLayer, boolean>> = {
  pipelines: { photography: false, structure: true, machinery: false, pipelines: true },
  machinery: { photography: true, structure: false, machinery: true, pipelines: false },
  overview: { photography: true, structure: true, machinery: false, pipelines: false },
};

export function viewLayerVisible(view: PresentationView | undefined, layer: ViewLayer): boolean | undefined {
  return view && layers[view][layer];
}

const categories = new Map<string, ViewLayer>([
  ['实景模型', 'photography'], ['工程模型', 'structure'], ['施工机械', 'machinery'], ['地下管线', 'pipelines'],
]);

export function presentationOverrides(view: PresentationView | undefined, personal: Record<string, boolean>,
  items: readonly { id: string; category: string }[]): Record<string, boolean> {
  if (!view) return personal;
  const effective = { ...personal };
  for (const item of items) {
    const layer = categories.get(item.category);
    if (layer) effective[item.id] = layers[view][layer];
  }
  return effective;
}

export function combinedSceneBounds(spheres: readonly (BoundingSphere | undefined)[]): BoundingSphere | undefined {
  const valid = spheres.filter((sphere): sphere is BoundingSphere => !!sphere && sphere.radius >= 0
    && [sphere.radius, sphere.center.x, sphere.center.y, sphere.center.z].every(Number.isFinite));
  return valid.length ? BoundingSphere.fromBoundingSpheres(valid) : undefined;
}
