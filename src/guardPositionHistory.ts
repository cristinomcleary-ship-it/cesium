import { validateRailSafetyPositionSample } from './railSafetyPositioning';
import type { RailSafetyPositionSample } from './railSafetyTypes';

export type GuardHistoryScope = { actorId: string; projectId: string; guardId: string; deviceId: string };
const storeName = 'fixes';
export const GUARD_REPLAY_LIMIT = 5000;

/** One append per authenticated observation. A compound key isolates every identity and deduplicates polling/tabs. */
export class GuardPositionHistory {
  private database?: Promise<IDBDatabase>;
  private open() {
    if (!this.database) {
      this.database = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('cesium-guard-position-history', 1);
        request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: ['actorId', 'projectId', 'guardId', 'deviceId', 'time'] });
        request.onsuccess = () => { const db = request.result; db.onversionchange = () => { db.close(); this.database = undefined; }; resolve(db); };
        request.onerror = () => reject(request.error);
      });
      void this.database.catch(() => { this.database = undefined; });
    }
    return this.database;
  }
  async append(scope: GuardHistoryScope, input: RailSafetyPositionSample) {
    const sample = validateRailSafetyPositionSample(input);
    if (!scope.actorId || !scope.guardId || sample.source !== 'measured' || sample.projectId !== scope.projectId || sample.deviceId !== scope.deviceId) return;
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put({ ...scope, time: Date.parse(sample.timestamp), sample });
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
  }
  async read(scope: GuardHistoryScope, from: number, to: number): Promise<{ samples: RailSafetyPositionSample[]; truncated: boolean }> {
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) throw new Error('人员轨迹的起止时间无效。');
    if (!scope.actorId || !scope.projectId || !scope.guardId || !scope.deviceId) throw new Error('人员轨迹缺少有效的账号或设备绑定。');
    const db = await this.open(), prefix = [scope.actorId, scope.projectId, scope.guardId, scope.deviceId];
    const range = IDBKeyRange.bound([...prefix, from], [...prefix, to]);
    return await new Promise((resolve, reject) => {
      const samples: RailSafetyPositionSample[] = [];
      const tx = db.transaction(storeName, 'readonly'), cursor = tx.objectStore(storeName).openCursor(range, 'prev');
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current || samples.length === GUARD_REPLAY_LIMIT) { resolve({ samples: samples.reverse(), truncated: !!current }); return; }
        try {
          const sample = validateRailSafetyPositionSample(current.value.sample);
          if (sample.source === 'measured' && sample.deviceId === scope.deviceId && sample.projectId === scope.projectId) samples.push(sample);
        } catch { reject(new Error('人员历史定位记录格式无效')); return; }
        current.continue();
      };
      tx.onabort = () => reject(tx.error); cursor.onerror = () => reject(cursor.error);
    });
  }
  close() { void this.database?.then(db => db.close(), () => {}); this.database = undefined; }
}
