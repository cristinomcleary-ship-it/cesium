import assert from 'node:assert/strict';
import test from 'node:test';
import { FUNCTION_CENTERS, centerForTab, matchesFunctionEntry } from './functionCenters.ts';

test('all existing professional entries have one home and no duplicate command', () => {
  const tabs = FUNCTION_CENTERS.flatMap(center => center.entries.flatMap(entry => entry.tab ? [entry.tab] : []));
  assert.deepEqual([...tabs].sort(), ['overview', 'sandtable', 'cad', 'models', 'temporary-works', 'underground-pipelines', 'machinery', 'rail-safety', 'tiles', 'gaussian-splats', 'gis', 'videoar', 'live-cameras', 'markup', 'report'].sort());
  const commands = FUNCTION_CENTERS.flatMap(center => center.entries.map(entry => entry.tab ?? entry.action));
  assert.equal(commands.length, new Set(commands).size);
  assert.equal(centerForTab('temporary-works'), 'construction');
  assert.equal(centerForTab('rail-safety'), 'safety');
  assert.equal(centerForTab('monitoring'), undefined);
  assert.equal(centerForTab('unknown'), undefined);
});

test('search understands business terms, center names, mixed case and multiple terms', () => {
  const results = (query: string) => FUNCTION_CENTERS.flatMap(center => center.entries.filter(entry => matchesFunctionEntry(center, entry, query)).map(entry => entry.tab ?? entry.action));
  assert.deepEqual(results('便道'), ['temporary-works']);
  assert.deepEqual(results('安全监测中心 机械'), ['machinery']);
  assert.deepEqual(results('  glb 模型  '), ['models']);
  assert.deepEqual(results('高斯 泼溅'), ['gaussian-splats']);
  assert.deepEqual(results('巡检融合中心'), ['videoar', 'live-cameras']);
  assert.deepEqual(results('摄像头 机位'), ['live-cameras']);
  for (const removed of ['地下与隐蔽工程', '计划与进度', '施工任务', '资源安排', '方案与资料', '基坑监测', '巡检与取证', '结构全息', '施工进度', '工程进度']) assert.deepEqual(results(removed), [], removed);
  assert.deepEqual(results('未开发的空洞修复'), []);
  assert.equal(results('').length, FUNCTION_CENTERS.reduce((total, center) => total + center.entries.length, 0));
});
