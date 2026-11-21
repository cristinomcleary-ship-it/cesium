import type { Model, Viewer } from 'cesium';
import type { EngineeringCatalog } from '../engineeringComponents/catalog';
import type { HologramDisplayValue } from '../constructionProgress/types';
import type { EngineeringProgressAppearance, EngineeringProgressEntry } from '../engineeringComponents/progressRenderAdapter';

/** Read-only display state; an empty historical selection never falls back to current records. */
export type EngineeringHologramProgress = {
  projectId: string; modelScopeId: string; assetFingerprint: string; modelRevision: string;
  components: readonly EngineeringProgressEntry[]; enabled: boolean; appearance: EngineeringProgressAppearance;
  source: 'current' | 'history'; effectUnitId?: string;
};

/** Persistent identity comes from the registered engineering entity, never a Cesium node index. */
export type EngineeringHologramBinding = {
  projectId: string; modelScopeId: string; assetFingerprint: string; actorId?: string | null;
  catalog: EngineeringCatalog; model: Model; instanceId: string;
  selectedComponentId?: string; selectedUnitId?: string; canView: boolean; canEdit: boolean;
  canBindResources?: boolean; canConfirmDesign?: boolean; signal?: AbortSignal;
  progress?: EngineeringHologramProgress;
};
export type EngineeringHologramOptions = {
  viewer: Viewer; getBinding(): EngineeringHologramBinding | null;
  toast(message: string, error?: boolean): void; beginInteractionSession?(): () => void;
};
export const defaultHologramDisplay = (): HologramDisplayValue => ({
  mode: 'overlay', opacity: 0.5, wireframe: true, direction: [0, 0, 1], distance: 5,
  level: 'whole', visible: true, step: 1, rotation: [0, 0, 0], scale: 1, hiddenComponentIds: [],
});
export function hologramBindingKey(binding: EngineeringHologramBinding | null): string | null {
  return binding ? JSON.stringify([binding.projectId, binding.modelScopeId, binding.assetFingerprint,
    binding.actorId ?? null, binding.instanceId]) : null;
}
