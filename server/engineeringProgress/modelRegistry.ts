import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { EngineeringCatalog, parseEngineeringStructure } from '../../src/engineeringComponents/catalog.ts';
import { JIASHAN_ENGINEERING_HASHES, type EngineeringAssetsOptions } from '../engineeringComponentsAssets.ts';
import { check, digest, ManagementError, text } from './domain.ts';
export type VerifiedEngineeringBundle = { catalog: EngineeringCatalog; rawCatalog: unknown; rawIndex: unknown; fingerprint: string; hashes: { catalog: string; fullModel: string; index: string } };
export type VerifiedLibraryModel = { libraryRecordId: string; modelSha256: string; unitId: string | null; bundle: VerifiedEngineeringBundle };
export type VerifiedUnit = { unitId: string; componentIds: string[]; modelUrl: string; structureUrl: string; modelSha256: string; structureSha256: string };
export type EngineeringModelRegistry = { bundle(): Promise<VerifiedEngineeringBundle>; library(projectId: string, libraryRecordId: string): Promise<VerifiedLibraryModel>; unit(unitId: string): Promise<VerifiedUnit> };
/** Only configured source roots and committed library records are read; caller URLs/paths are never authority. */
export function createEngineeringModelRegistry(options: EngineeringAssetsOptions & { libraryRoot: string; libraryProjectId: string }): EngineeringModelRegistry {
 const expected = options.expectedHashes ?? JIASHAN_ENGINEERING_HASHES;
 const cache = new Map<string, { signature: string; sha256: string; content?: Buffer }>();
 let cachedBundle: VerifiedEngineeringBundle | undefined;
 async function read(rootInput: string, name: string, required?: string, json = false) {
  check(isAbsolute(rootInput), 'PROGRESS_ASSET_ROOT', '工程资源尚未配置', 422);
  const root = await realpath(resolve(rootInput));
  check(name.length > 0 && !isAbsolute(name) && !name.includes('\\') && !name.includes(':') && !name.split('/').some(p => !p || p === '.' || p === '..'), 'PROGRESS_ASSET_PATH', '工程资源路径无效');
  let current = root;
  for (const part of name.split('/')) { current = join(current, part); check(!(await lstat(current)).isSymbolicLink(), 'PROGRESS_ASSET_LINK', '工程资源路径不能通过链接重定向', 422); }
  const actual = await realpath(current), rel = relative(root, actual);
  check(rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel), 'PROGRESS_ASSET_PATH', '工程资源越界');
  const handle = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
   const info = await handle.stat(); check(info.isFile(), 'PROGRESS_ASSET_FILE', '工程资源不是文件', 422);
   const sig = (s: typeof info) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');
   let result = cache.get(actual);
   if (!result || result.signature !== sig(info) || json && !result.content) {
    if (json) check(info.size <= 64 * 1024 * 1024, 'PROGRESS_ASSET_SIZE', '台账超过读取预算', 422);
    const hash = createHash('sha256'), chunks: Buffer[] = [];
    for await (const chunk of handle.createReadStream({ autoClose: false })) { hash.update(chunk); if (json) chunks.push(Buffer.from(chunk)); }
    check(sig(await handle.stat()) === sig(info), 'PROGRESS_ASSET_CHANGED', '资源读取期间发生变化', 409);
    result = { signature: sig(info), sha256: hash.digest('hex'), ...(json ? { content: Buffer.concat(chunks) } : {}) }; cache.set(actual, result);
   }
   check(!required || result.sha256 === required, 'PROGRESS_ASSET_HASH', '模型或目录与核验包不一致', 422);
   check(await realpath(current) === actual && sig(await stat(actual)) === sig(info), 'PROGRESS_ASSET_CHANGED', '资源路径读取期间变化', 409);
   return result;
  } finally { await handle.close(); }
 }
 async function bundle(): Promise<VerifiedEngineeringBundle> {
  try {
   check(!!options.directory, 'PROGRESS_ASSETS_UNAVAILABLE', '工程资源尚未连接', 422);
   const cat = await read(options.directory!, 'components.json', expected.catalog, true);
   const index = await read(options.directory!, 'structure-library/index.json', expected.index, true);
   await read(options.directory!, 'models/Jiashan.glb', expected.fullModel);
   if (!cachedBundle) {
    const rawCatalog: unknown = JSON.parse(cat.content!.toString('utf8')), rawIndex: unknown = JSON.parse(index.content!.toString('utf8'));
    const fingerprint = digest([expected.catalog, expected.fullModel, expected.index].join('\n'));
    cachedBundle = { rawCatalog, rawIndex, fingerprint, hashes: expected, catalog: new EngineeringCatalog(rawCatalog, { assetFingerprint: fingerprint, structureIndex: rawIndex }) };
   }
   return cachedBundle;
  } catch (error) { if (error instanceof ManagementError) throw error; throw new ManagementError(422, 'PROGRESS_ASSETS_UNAVAILABLE', '工程原始资源不可读或目录无效'); }
 }
 async function library(projectId: string, libraryRecordId: string): Promise<VerifiedLibraryModel> {
  check(projectId === options.libraryProjectId, 'PROGRESS_LIBRARY_PROJECT', '此项目未绑定原资料库', 403);
  check(/^[A-Za-z0-9_-]{1,80}$/.test(libraryRecordId), 'PROGRESS_LIBRARY_ID', '资料编号无效');
  try {
   try { await lstat(join(options.libraryRoot, 'deleted', libraryRecordId + '.json')); throw new ManagementError(410, 'PROGRESS_LIBRARY_DELETED', '资料已删除'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
   const metadata = await read(options.libraryRoot, 'records/' + libraryRecordId + '/record.json', undefined, true);
   const record = JSON.parse(metadata.content!.toString('utf8'));
   check(record?.version === 1 && record.id === libraryRecordId && record.kind === 'Model' && record.files && typeof record.files === 'object', 'PROGRESS_LIBRARY_RECORD', '必须使用已提交模型资料', 422);
   const data = await bundle(); const matches: { modelSha256: string; unitId: string | null }[] = [];
   for (const [slot, file] of Object.entries(record.files) as [string, { url?: unknown }][]) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(slot) || typeof file?.url !== 'string' || !file.url.toLowerCase().endsWith('.glb')) continue;
    const prefix = '/__library/files/' + libraryRecordId + '/' + slot + '/';
    check(file.url.startsWith(prefix) && !/[?#]/.test(file.url), 'PROGRESS_LIBRARY_URL', '模型资料URL无效', 422);
    const name = decodeURIComponent(file.url.slice(prefix.length));
    const checked = await read(options.libraryRoot, 'records/' + libraryRecordId + '/' + slot + '/' + name);
    const unit = [...data.catalog.unitAssets.values()].find(u => u.sha256 === checked.sha256);
    check(checked.sha256 === expected.fullModel || !!unit, 'PROGRESS_LIBRARY_HASH', '实际资料GLB不属于核验工程包', 422);
    matches.push({ modelSha256: checked.sha256, unitId: checked.sha256 === expected.fullModel ? null : unit!.id });
   }
   check(matches.length === 1, 'PROGRESS_LIBRARY_AMBIGUOUS', '资料必须具有唯一可核验GLB', 422);
   return { libraryRecordId, ...matches[0], bundle: data };
  } catch (error) { if (error instanceof ManagementError) throw error; throw new ManagementError(422, 'PROGRESS_LIBRARY_UNAVAILABLE', '已提交资料不存在或模型文件不可读'); }
 }
 async function unit(unitId: string): Promise<VerifiedUnit> {
  const data = await bundle(), unit = data.catalog.unitAssets.get(text(unitId, '单元编号'));
  check(unit, 'HOLOGRAM_UNIT', '单元不在核验结构库', 404);
  await read(options.directory!, unit!.path + '/model.glb', unit!.sha256);
  const json = await read(options.directory!, unit!.path + '/structure.json', undefined, true);
  let structure; try { structure = parseEngineeringStructure(JSON.parse(json.content!.toString('utf8')), data.catalog, unitId); } catch { throw new ManagementError(422, 'HOLOGRAM_STRUCTURE', '结构包成员与台账不一致'); }
  check(structure.model === 'model.glb', 'HOLOGRAM_STRUCTURE', '结构包模型路径无效', 422);
  return { unitId, componentIds: [...structure.componentIds], modelUrl: '/__engineering-components/' + unit!.path + '/model.glb', structureUrl: '/__engineering-components/' + unit!.path + '/structure.json', modelSha256: unit!.sha256, structureSha256: json.sha256 };
 }
 return { bundle, library, unit };
}