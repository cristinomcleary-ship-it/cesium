import { createHash } from 'node:crypto';
import { ManagementError, allow, type Actor } from '../management/domain.ts';
import type { EngineeringCatalog } from '../../src/engineeringComponents/catalog.ts';
import type { ConstructionStatus, ProgressCapabilities, ProgressSelector } from '../../src/constructionProgress/types.ts';
export { ManagementError };
export function check(condition: unknown, code: string, message: string, status = 400): asserts condition { if (!condition) throw new ManagementError(status, code, message); }
export function object(value: unknown): Record<string, unknown> { check(value && typeof value === 'object' && !Array.isArray(value), 'PROGRESS_INPUT', '参数必须为对象'); return value as Record<string, unknown>; }
export function fields(value: Record<string, unknown>, allowed: readonly string[]) { check(Object.keys(value).every(key => allowed.includes(key)), 'PROGRESS_FIELD', '含不支持的字段'); }
export function text(value: unknown, label: string, max = 500): string { check(typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value), 'PROGRESS_INPUT', label + '无效'); return value as string; }
export function key(value: unknown, label = '编号'): string { const result = text(value, label, 160); check(/^[A-Za-z0-9_:.-]+$/.test(result), 'PROGRESS_ID', label + '无效'); return result; }
export function revision(value: unknown): number { check(Number.isSafeInteger(value) && Number(value) >= 0, 'PROGRESS_REVISION', '必须提供非负整数修订号'); return value as number; }
export function status(value: unknown): ConstructionStatus { check(['pending', 'inProgress', 'completed'].includes(String(value)), 'PROGRESS_STATUS', '施工状态无效'); return value as ConstructionStatus; }
export function fingerprint(value: unknown): string { check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'PROGRESS_FINGERPRINT', '资产指纹无效'); return value as string; }
export const canonical = (value: unknown): string => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}' : JSON.stringify(value);
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export function authorize(actor: Actor, permission: 'read' | 'field' | 'admin' | 'confirm' = 'read') { allow(actor, 'read'); allow(actor, 'models'); check(actor.taskIds === undefined, 'PROGRESS_TASK_SCOPE', '任务范围尚未建立构件授权映射', 403); allow(actor, permission); }
export function capabilities(actor: Actor): ProgressCapabilities { const read = actor.taskIds === undefined && actor.permissions.includes('read') && actor.permissions.includes('models'); return { read, register: read && actor.permissions.includes('admin'), write: read && actor.permissions.includes('field'), correct: read && actor.permissions.includes('confirm'), hologramWrite: read && actor.permissions.includes('field') }; }
export function businessDate(at: string, timezone: string): string { try { return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at)); } catch { throw new ManagementError(400, 'PROGRESS_TIMEZONE', '工程时区或时间无效'); } }
export function validDate(value: unknown): string { const date = text(value, '业务日期', 10); check(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date + 'T00:00:00Z')) && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date, 'PROGRESS_DATE', '业务日期无效'); return date; }
export function nextDate(date: string, offset = 1) { return new Date(Date.parse(date + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10); }
/** Find a local date boundary, including DST days of 23/25 hours; never assumes a 24-hour local day. */
export function dayStart(date: string, timezone: string): string {
 validDate(date); let low = Date.parse(date + 'T00:00:00Z') - 36 * 3600000, high = low + 72 * 3600000;
 while (low < high) { const mid = Math.floor((low + high) / 2); if (businessDate(new Date(mid).toISOString(), timezone) < date) low = mid + 1; else high = mid; }
 check(businessDate(new Date(low).toISOString(), timezone) === date, 'PROGRESS_DATE_SKIPPED', '工程时区中不存在此业务日'); return new Date(low).toISOString();
}
export const dayEnd = (date: string, timezone: string) => dayStart(nextDate(date), timezone);
export function selectMembers(catalog: EngineeringCatalog, input: unknown): string[] {
 const s = object(input); fields(s, s.kind === 'all' ? ['kind'] : s.kind === 'components' ? ['kind', 'ids'] : ['kind', 'id']); let ids: readonly string[];
 if (s.kind === 'all') ids = catalog.components.map(c => c.id);
 else if (s.kind === 'components') { check(Array.isArray(s.ids) && s.ids.length <= 100000, 'PROGRESS_SELECTION', '构件列表无效或超过预算'); ids = [...new Set(s.ids.map(v => text(v, '构件编号', 2048)))]; }
 else if (s.kind === 'type') ids = catalog.components.filter(c => c.type === text(s.id, '类型')).map(c => c.id);
 else { check(s.kind === 'group' || s.kind === 'unit', 'PROGRESS_SELECTION', '选择器无效'); try { ids = catalog.getMembers(s as ProgressSelector & { kind: 'group' | 'unit'; id: string }).filter(id => catalog.itemsById.get(id)?.kind === 'component'); } catch { throw new ManagementError(400, 'PROGRESS_SELECTION', '目录范围不存在'); } }
 check(ids.length > 0 && ids.length <= 100000, 'PROGRESS_SELECTION', '请选择实体构件，批次最多100000件');
 check(ids.every(id => catalog.itemsById.get(id)?.kind === 'component'), 'PROGRESS_MEMBER', '批次含未知构件或参考几何，已整体拒绝'); return [...ids];
}