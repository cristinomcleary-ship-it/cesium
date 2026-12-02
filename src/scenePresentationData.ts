import type { SceneDisplayItem } from './sceneDisplayPanel';

export type ScenePresentationCategory = {
  name: string;
  total: number;
  visible: number;
  hidden: number;
  unplaced: number;
};

export type ScenePresentationSummary = {
  total: number;
  visible: number;
  hidden: number;
  unplaced: number;
  categories: ScenePresentationCategory[];
  counts: {
    models: number;
    machinery: number;
    temporary: number;
    safety: number;
    markup: number;
    spatial: number;
    pipelines: number;
  };
};

const SAFETY_CATEGORIES = new Set([
  '防护人员', '防护责任区', '人员工作区', '铁路安全限界',
  '机械倾覆范围', '机械工作范围', '机械活动范围', '施工分类区域',
]);
const SPATIAL_CATEGORIES = new Set(['CAD 图纸', '实景模型', 'GIS 数据', '地表编辑']);

/** Read-only totals from the existing permission-filtered scene directory. */
export function summarizeScenePresentation(
  items: readonly SceneDisplayItem[],
  overrides: Readonly<Record<string, boolean>> = {},
): ScenePresentationSummary {
  const summary: ScenePresentationSummary = {
    total: items.length, visible: 0, hidden: 0, unplaced: 0, categories: [],
    counts: { models: 0, machinery: 0, temporary: 0, safety: 0, markup: 0, spatial: 0, pipelines: 0 },
  };
  const categories = new Map<string, ScenePresentationCategory>();
  for (const item of items) {
    const name = item.category || '其他';
    let category = categories.get(name);
    if (!category) {
      category = { name, total: 0, visible: 0, hidden: 0, unplaced: 0 };
      categories.set(name, category);
    }
    category.total++;
    const state = item.visibilityAvailable === false ? 'unplaced'
      : (overrides[item.id] ?? item.visible) ? 'visible' : 'hidden';
    summary[state]++;
    category[state]++;

    if (name === '工程模型') summary.counts.models++;
    else if (name === '施工机械') summary.counts.machinery++;
    else if (name === '临建规划') summary.counts.temporary++;
    else if (name === '标绘对象') summary.counts.markup++;
    else if (name === '地下管线') summary.counts.pipelines++;
    else if (SAFETY_CATEGORIES.has(name)) summary.counts.safety++;
    else if (SPATIAL_CATEGORIES.has(name)) summary.counts.spatial++;
  }
  summary.categories = [...categories.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'zh-CN'));
  return summary;
}
