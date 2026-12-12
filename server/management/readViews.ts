import type { DatabaseSync } from 'node:sqlite';
import type { ManagementRecord } from '../../src/managementTypes.ts';
import type { Actor } from './domain.ts';

export type DecodeRecord = (data: string) => ManagementRecord;

/** One active permission scope per connection. Never retain an uncommitted view.
 * Values are private to response serialization and read-only gateway closures.
 * Any result returned to an in-process consumer must be detached by the store.
 */
export function createManagementReadViews(db: DatabaseSync) {
  const changes = db.prepare('SELECT total_changes() AS writes, data_version AS external FROM pragma_data_version');
  const stamp = () => {
    const row = changes.get() as { writes: number; external: number };
    return row.writes + '/' + row.external;
  };
  const views = new Map<string, unknown>();
  const decoded = new Map<string, ManagementRecord>();
  let scope = '', version = '', characters = 0;
  const maxCharacters = 8 * 1024 * 1024;
  const decode: DecodeRecord = data => {
    const hit = decoded.get(data);
    if (hit) return hit;
    const record = JSON.parse(data) as ManagementRecord;
    if (data.length <= maxCharacters) {
      while (decoded.size >= 16384 || characters + data.length > maxCharacters) {
        const oldest = decoded.keys().next().value!;
        characters -= oldest.length;
        decoded.delete(oldest);
      }
      decoded.set(data, record);
      characters += data.length;
    }
    return record;
  };
  return function view<T>(projectId: string, actor: Actor, part: 'snapshot' | 'machinery' | 'positioning',
                          build: (decode: DecodeRecord) => T): T {
    if (db.isTransaction !== false) return build(data => JSON.parse(data));
    const nextScope = JSON.stringify([projectId, actor.authMode, actor.id, actor.displayName,
      actor.roles, actor.permissions, actor.taskIds, actor.expiresAt]);
    const current = stamp();
    if (scope !== nextScope) {
      scope = nextScope;
      decoded.clear(); characters = 0;
      views.clear();
    }
    if (version !== current) {
      // Includes writes from this connection (even after rollback) and commits
      // by other connections. Reuse decoding only for byte-identical records.
      views.clear();
      version = current;
    }
    if (views.has(part)) return views.get(part) as T;
    const result = build(decode);
    if (current === stamp() && scope === nextScope) views.set(part, result);
    return result;
  };
}
