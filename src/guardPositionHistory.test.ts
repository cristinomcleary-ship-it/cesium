import assert from 'node:assert/strict';
import test from 'node:test';
import { GuardPositionHistory } from './guardPositionHistory.ts';
import type { RailSafetyPositionSample } from './railSafetyTypes.ts';

const scope = { actorId: 'user', projectId: 'test', guardId: 'guard', deviceId: 'device' };
const measured: RailSafetyPositionSample = { projectId: 'test', deviceId: 'device', source: 'measured', coordinateSystem: 'WGS84',
  timestamp: '2026-12-05T00:00:00Z', accuracyMeters: 1, position: { longitude: 120, latitude: 31, height: 10 } };

test('simulations and mismatched bindings never open the guard archive', async () => {
  const archive = new GuardPositionHistory();
  await archive.append(scope, { ...measured, source: 'simulated' });
  await archive.append(scope, { ...measured, deviceId: 'someone-else' });
  await archive.append(scope, { ...measured, projectId: 'other' });
  await archive.append({ ...scope, actorId: '' }, measured);
  await archive.append({ ...scope, guardId: '' }, measured);
});

test('invalid read bounds and incomplete scope cannot start a history query', async () => {
  const archive = new GuardPositionHistory();
  for (const [start, end] of [[NaN, 1], [0, Infinity], [3, 1]]) {
    await assert.rejects(archive.read(scope, start, end), /时间无效/);
  }
  await assert.rejects(archive.read({ ...scope, deviceId: '' }, 0, 1), /账号或设备绑定/);
});
