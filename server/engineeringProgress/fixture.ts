import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { digest } from './domain.ts';
import { createEngineeringModelRegistry } from './modelRegistry.ts';
import { createEngineeringProgressStore, type ProgressAccess } from './store.ts';
import { rolePermissions, type Actor } from '../management/domain.ts';
import type { TestContext } from 'node:test';
export async function progressFixture(t: TestContext, count = 4, zone = 'Asia/Shanghai') {
 const directory = await mkdtemp(join(tmpdir(), 'cesium-engineering-progress-')), assets = join(directory, 'assets'), data = join(directory, 'data');
 await mkdir(join(assets, 'models'), { recursive: true }); await mkdir(data);
 const full = Buffer.from('glTF synthetic full model'), unitA = Buffer.from('glTF synthetic unit A'), unitB = Buffer.from('glTF synthetic unit B');
 const groups = [{ id: 'root', name: 'Root', parentId: null }, { id: 'group-A', name: 'A', parentId: 'root' }, { id: 'group-B', name: 'B', parentId: 'root' }];
 const components = Array.from({ length: count }, (_, i) => ({ id: 'c' + i, name: 'Component ' + i, parentId: i % 2 ? 'group-B' : 'group-A', unitId: i % 2 ? 'B' : 'A', type: i % 2 ? 'wall' : 'cap', typeName: 'synthetic', visible: true, occlusion: true, geometryRef: { file: 'models/Jiashan.glb', node: 'c' + i, mesh: 'c' + i }, bounds_m: [[0, 0, 0], [1, 2, 3]] }));
 const references = [{ id: 'reference', name: 'Reference', parentId: 'root', mode: 'line', visible: true, occlusion: false }];
 const catalog = JSON.stringify({ schema: 'jiashan/component-library/2.0', units: 'm', modelRevision: 'synthetic-v1', geometryFile: 'models/Jiashan.glb', components, referenceGeometry: references, groups });
 const index = JSON.stringify(Object.fromEntries(['A', 'B'].map((id, i) => [id, { path: 'structure-library/bridge/' + id, count: components.filter(c => c.unitId === id).length, sha256: digest(i ? unitB : unitA) }])));
 await writeFile(join(assets, 'models/Jiashan.glb'), full); await writeFile(join(assets, 'components.json'), catalog); await mkdir(join(assets, 'structure-library')); await writeFile(join(assets, 'structure-library/index.json'), index);
 for (const [id, bytes] of [['A', unitA], ['B', unitB]] as const) { const dir = join(assets, 'structure-library/bridge', id); await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'model.glb'), bytes); await writeFile(join(dir, 'structure.json'), JSON.stringify({ unitId: id, model: 'model.glb', componentIds: components.filter(c => c.unitId === id).map(c => c.id), linkedSupportIds: [], sourceLocalCoordinates: true, coordinateFrame: 'synthetic-local' })); }
 async function library(id: string, bytes = unitA) { const dir = join(data, 'records', id); await mkdir(join(dir, 'data'), { recursive: true }); await writeFile(join(dir, 'data/model.glb'), bytes); await writeFile(join(dir, 'record.json'), JSON.stringify({ version: 1, id, kind: 'Model', name: id, visible: true, settings: {}, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', files: { data: { name: 'model.glb', url: '/__library/files/' + id + '/data/model.glb' } } })); }
 await library('unit-a'); await library('unit-b', unitB); await library('same-asset-other-entity');
 const expectedHashes = { catalog: digest(catalog), fullModel: digest(full), index: digest(index) };
 const registry = createEngineeringModelRegistry({ directory: assets, expectedHashes, libraryRoot: data, libraryProjectId: 'safety:project' });
 let at = '2026-11-01T01:00:00.000Z', actor: Actor = { id: 'owner', displayName: 'Synthetic owner', authMode: 'local-account', roles: ['owner'], permissions: [...rolePermissions.owner] }, revoked = false, failCommit = false, failSnapshot = false;
 let queue: Promise<unknown> = Promise.resolve();
 const access: ProgressAccess = { projectId: 'safety:project', actor, fresh() { if (revoked) throw new Error('revoked synthetic account'); return actor; }, project() { return { id: 'safety:project', timezone: zone } as ReturnType<ProgressAccess['project']>; }, serialize<T>(task: () => T | Promise<T>): Promise<T> { const result = queue.catch(() => undefined).then(task); queue = result; return result; } };
 const stores: ReturnType<typeof createEngineeringProgressStore>[] = [];
 const open = () => { const store = createEngineeringProgressStore({ directory: data, registry, now: () => at, snapshotIntervalMs: 0, beforeSnapshotCommit() { if (failSnapshot) throw new Error('synthetic snapshot fault'); }, beforeCommit() { if (failCommit) throw new Error('synthetic transaction fault'); } }); stores.push(store); return store; };
 const store = open();
 t.after(async () => { for (const s of stores) s.close(); if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error('Unsafe synthetic cleanup path'); await rm(directory, { recursive: true, force: true }); });
 const bundle = await registry.bundle(); let sequence = 0;
 const register = (libraryRecordId = 'unit-a', extra = {}) => store.register(access, { projectId: access.projectId, libraryRecordId, assetFingerprint: bundle.fingerprint, idempotencyKey: 'register-' + (++sequence), ...extra });
 return { directory, data, assets, registry, expectedHashes, store, open, access, bundle, full, unitA, unitB, library, register, now: () => at, time(value: string) { at = value; }, actor(value: Actor) { actor = value; }, revoke(value = true) { revoked = value; }, fail(value = true) { failCommit = value; }, failSnapshots(value = true) { failSnapshot = value; } };
}