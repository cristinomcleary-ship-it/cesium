import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeScenePresentation } from './scenePresentationData.ts';
import type { SceneDisplayItem } from './sceneDisplayPanel';

function item(id: string, category: string, visible = true): SceneDisplayItem {
  return { id, name: id, category, visible };
}

test('empty scene produces zero totals without invented categories or status', () => {
  assert.deepEqual(summarizeScenePresentation([]), {
    total: 0, visible: 0, hidden: 0, unplaced: 0, categories: [],
    counts: { models: 0, machinery: 0, temporary: 0, safety: 0, markup: 0, spatial: 0, pipelines: 0 },
  });
});

test('unplaced machinery is counted independently of visibility and overrides', () => {
  const summary = summarizeScenePresentation([
    { ...item('unplaced', '施工机械'), visibilityAvailable: false },
    item('placed', '施工机械'),
    item('hidden', '施工机械', false),
  ], { unplaced: true, placed: false, hidden: true });
  assert.equal(summary.total, 3);
  assert.equal(summary.visible, 1);
  assert.equal(summary.hidden, 1);
  assert.equal(summary.unplaced, 1);
  assert.equal(summary.counts.machinery, 3);
  assert.deepEqual(summary.categories, [{ name: '施工机械', total: 3, visible: 1, hidden: 1, unplaced: 1 }]);
});

test('personal overrides take precedence and aggregation does not alter or invoke scene objects', () => {
  const items = Object.freeze([
    Object.freeze({ ...item('a', '工程模型'), locate: () => { throw new Error('A summary must not locate a model'); } }),
    Object.freeze(item('b', '工程模型', false)),
    Object.freeze(item('c', '工程模型')),
  ]);
  const overrides = Object.freeze({ a: false, b: true, stale: true });
  const summary = summarizeScenePresentation(items, overrides);
  assert.deepEqual([summary.total, summary.visible, summary.hidden, summary.unplaced], [3, 2, 1, 0]);
  assert.deepEqual(items.map(value => value.visible), [true, false, true]);
  assert.deepEqual(overrides, { a: false, b: true, stale: true });
});

test('category counters use actual scene object families without interpreting risk or progress data', () => {
  const categories = ['工程模型', '施工机械', '临建规划', '标绘对象',
    'CAD 图纸', '实景模型', 'GIS 数据', '地表编辑',
    '防护人员', '防护责任区', '人员工作区', '铁路安全限界',
    '机械倾覆范围', '机械工作范围', '机械活动范围', '施工分类区域',
    '风险管控', '施工进度'];
  const summary = summarizeScenePresentation(categories.map((name, index) => item(String(index), name)));
  assert.deepEqual(summary.counts, { models: 1, machinery: 1, temporary: 1, safety: 8, markup: 1, spatial: 4, pipelines: 0 });
  assert.equal(summary.total, categories.length);
  assert.equal(summary.visible, categories.length);
});

test('saved pipelines have their own presentation count and preserve visibility and loading state', () => {
  const summary = summarizeScenePresentation([
    item('pipeline:visible', '地下管线'),
    item('pipeline:hidden', '地下管线'),
    { ...item('pipeline:loading', '地下管线'), visibilityAvailable: false },
    item('model', '工程模型'),
  ], { 'pipeline:hidden': false, 'pipeline:loading': true });
  assert.equal(summary.counts.pipelines, 3);
  assert.equal(summary.counts.models, 1);
  assert.equal(summary.counts.spatial, 0);
  assert.deepEqual(summary.categories.find(category => category.name === '地下管线'),
    { name: '地下管线', total: 3, visible: 1, hidden: 1, unplaced: 1 });
  assert.deepEqual([summary.total, summary.visible, summary.hidden, summary.unplaced], [4, 2, 1, 1]);
});

test('category ranking is by total and then Chinese name, keeping each subtotal consistent', () => {
  const summary = summarizeScenePresentation([
    item('1', '标绘对象'), item('2', '工程模型'), item('3', '工程模型', false),
    item('4', '施工机械'), item('5', 'CAD 图纸'),
  ]);
  assert.equal(summary.categories[0].name, '工程模型');
  assert.deepEqual(summary.categories.slice(1).map(category => category.name), ['标绘对象', '施工机械', 'CAD 图纸'].sort((a, b) => a.localeCompare(b, 'zh-CN')));
  for (const category of summary.categories) assert.equal(category.total, category.visible + category.hidden + category.unplaced);
  assert.equal(summary.total, summary.categories.reduce((total, category) => total + category.total, 0));
});
