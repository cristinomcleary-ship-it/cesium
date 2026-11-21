import type { EngineeringCatalog, EngineeringItem } from '../engineeringComponents/catalog';
import type { ConstructionStatus, ProgressComponentState, ProgressCounts, ProgressSelector } from './types';
export const STATUS_LABELS: Record<ConstructionStatus, string> = { pending: '未施工', inProgress: '正在施工', completed: '已完成' };
export type ProgressTreeRow = { id: string; name: string; group: boolean; depth: number; expanded: boolean; selected: boolean | 'mixed'; active: boolean; counts: ProgressCounts; summary: string };
export function progressCounts(ids: readonly string[], states: ReadonlyMap<string, ProgressComponentState>): ProgressCounts {
  const result: ProgressCounts = { pending: 0, inProgress: 0, completed: 0, total: ids.length };
  for (const id of ids) result[states.get(id)?.status ?? 'pending']++;
  return result;
}
export function progressSummary(counts: ProgressCounts): string {
  if (!counts.total) return '无实体构件';
  for (const status of ['pending', 'inProgress', 'completed'] as const) if (counts[status] === counts.total) return STATUS_LABELS[status];
  return '部分完成';
}
export function selectorMembers(catalog: EngineeringCatalog, selector: ProgressSelector): string[] {
  if (selector.kind === 'all') return catalog.components.map(item => item.id);
  if (selector.kind === 'components') {
    const ids = [...new Set(selector.ids)];
    if (!ids.length || ids.some(id => catalog.itemsById.get(id)?.kind !== 'component')) throw new Error('选择中包含未知构件或参考对象');
    return ids;
  }
  if (selector.kind === 'type') return catalog.components.filter(item => item.type === selector.id).map(item => item.id);
  return catalog.getMembers({ kind: selector.kind, id: selector.id }).filter(id => catalog.itemsById.get(id)?.kind === 'component');
}
export function buildProgressRows(catalog: EngineeringCatalog, states: ReadonlyMap<string, ProgressComponentState>, options: {
  search: string; unitId: string; expanded: ReadonlySet<string>; selected: ReadonlySet<string>; activeId?: string | null;
}): { rows: ProgressTreeRow[]; ids: string[]; counts: ProgressCounts } {
  const needle = options.search.trim().toLocaleLowerCase();
  const includes = (item: EngineeringItem) => (!options.unitId || item.unitId === options.unitId)
    && (!needle || [item.id, item.name, item.typeName, item.unitId ?? ''].join(' ').toLocaleLowerCase().includes(needle));
  const ids = catalog.components.filter(includes).map(item => item.id), included = new Set(ids);
  const groups = new Map<string, string[]>();
  for (const id of ids) for (const group of catalog.getAncestors(id)) { const current = groups.get(group); if (current) current.push(id); else groups.set(group, [id]); }
  const rows: ProgressTreeRow[] = [];
  const visit = (id: string, depth: number) => {
    const group = catalog.groupsById.get(id), members = group ? groups.get(id) ?? [] : included.has(id) ? [id] : [];
    if (!members.length) return;
    const counts = progressCounts(members, states), checked = members.reduce((sum, key) => sum + Number(options.selected.has(key)), 0);
    rows.push({ id, name: group?.name ?? catalog.itemsById.get(id)!.name, group: !!group, depth,
      expanded: options.expanded.has(id), selected: checked === members.length ? true : checked ? 'mixed' : false,
      active: options.activeId === id, counts, summary: progressSummary(counts) });
    if (group && (options.expanded.has(id) || needle)) for (const child of catalog.childrenByGroup.get(id) ?? []) visit(child, depth + 1);
  };
  for (const root of catalog.rootGroupIds) visit(root, 0);
  return { rows, ids, counts: progressCounts(ids, states) };
}
export function assertCompleteProgress(catalog: EngineeringCatalog, components: readonly ProgressComponentState[]): void {
  if (components.length !== catalog.components.length) throw new Error('状态成员数与模型台账不一致，未应用到三维场景');
  const seen = new Set<string>();
  for (const item of components) {
    if (seen.has(item.componentId) || catalog.itemsById.get(item.componentId)?.kind !== 'component'
      || !['pending', 'inProgress', 'completed'].includes(item.status) || !Number.isSafeInteger(item.revision) || item.revision < 0)
      throw new Error('状态中存在重复、未知构件或无效状态，未应用到三维场景');
    seen.add(item.componentId);
  }
}