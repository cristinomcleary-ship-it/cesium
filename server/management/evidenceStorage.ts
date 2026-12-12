import { closeSync,existsSync,openSync,readFileSync,readSync,realpathSync,statSync } from "node:fs";
import { createHash } from "node:crypto";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { join,relative,isAbsolute } from "node:path";
import type { ManagementRecord } from "../../src/managementTypes.ts";
import { ensure,id,ManagementError } from "./domain.ts";
const inside=(root:string,file:string)=>{const part=relative(root,file);return !!part&&part!==".."&&!part.startsWith("..\\")&&!part.startsWith("../")&&!isAbsolute(part);};
/** The digest and the response use the same open file, even after a pathname swap. */
export async function openEvidenceDownload(record: ManagementRecord, root: string, disconnected: () => boolean) {
 const folder = join(root, "management-files");
 ensure(record.status === "ready", "EVIDENCE_UNAVAILABLE", "附件上传未完成或已失效");
 let handle: FileHandle | undefined;
 try {
  const path = await realpath(join(folder, id(record.storageName)));
  ensure(inside(await realpath(folder), path), "EVIDENCE_PATH_INVALID", "附件位置不属于受控存储");
  handle = await open(path, "r");
  const info = await handle.stat();
  ensure(info.isFile() && info.size === record.size, "EVIDENCE_MISSING", "附件文件缺失或大小已变化");
  if (record.sha256) {
   const hash = createHash("sha256");
   const block = Buffer.allocUnsafe(Math.min(256 * 1024, info.size));
   for (let offset = 0; offset < info.size;) {
    if (disconnected()) throw new ManagementError(499, "DOWNLOAD_ABORTED", "已取消读取附件");
    const { bytesRead } = await handle.read(block, 0, Math.min(block.length, info.size - offset), offset);
    ensure(bytesRead > 0, "EVIDENCE_CHANGED", "读取期间附件发生变化");
    hash.update(block.subarray(0, bytesRead));
    offset += bytesRead;
   }
   ensure(hash.digest("hex") === record.sha256, "EVIDENCE_CHANGED", "附件内容已变化，不能引用旧证据");
  }
  const current = await stat(path);
  ensure(current.ino === info.ino && current.dev === info.dev && current.size === info.size && current.mtimeMs === info.mtimeMs,
   "EVIDENCE_CHANGED", "读取期间附件发生变化");
  return handle;
 } catch (error) {
  await handle?.close();
  if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) ensure(false, "EVIDENCE_MISSING", "附件文件已缺失");
  throw error;
 }
}

// A command already inside a synchronous SQLite transaction cannot yield.
function hashEvidence(file: string) {
 const fd = openSync(file, "r");
 try {
  const hash = createHash("sha256"), block = Buffer.allocUnsafe(256 * 1024);
  for (;;) {
   const count = readSync(fd, block, 0, block.length, null);
   if (!count) return hash.digest("hex");
   hash.update(block.subarray(0, count));
  }
 } finally { closeSync(fd); }
}

/** Synchronous checks run inside the same transaction as the consuming command. */
export function validateEvidenceStorage(record:ManagementRecord,root:string,libraryRoot:string,customResolver=false){
 ensure(record.status==="ready","EVIDENCE_UNAVAILABLE","附件上传未完成或已失效");
 if(record.storageName){const directory=join(root,"management-files"),file=join(directory,id(record.storageName));ensure(existsSync(file),"EVIDENCE_MISSING","附件文件已缺失");const actual=realpathSync(file);ensure(inside(realpathSync(directory),actual),"EVIDENCE_PATH_INVALID","附件位置不属于受控存储");ensure(statSync(actual).isFile()&&statSync(actual).size===record.size,"EVIDENCE_MISSING","附件文件缺失或大小已变化");if(record.sha256)ensure(hashEvidence(actual)===record.sha256,"EVIDENCE_CHANGED","附件内容已变化，不能引用旧证据");return;}
 ensure(typeof record.url==="string"&&record.url.startsWith("/__library/files/"),"EVIDENCE_SOURCE","附件来源无效");
 // An explicitly injected resolver is a trusted external adapter used by isolated CPU fixtures.
 if(customResolver)return;
 try{const parsed=record.url.match(/^\/__library\/files\/([^/]+)\/([^/]+)\/(.+)$/);ensure(parsed,"EVIDENCE_SOURCE","原资料地址无效");const [,recordId,slot,encoded]=parsed;id(recordId);id(slot);const file=decodeURIComponent(encoded);ensure(!/[\\\0:]/.test(file)&&file.split("/").every(p=>p&&p!=="."&&p!==".."),"EVIDENCE_PATH_INVALID","原资料路径无效");ensure(!existsSync(join(libraryRoot,"deleted",recordId+".json")),"EVIDENCE_UNAVAILABLE","原资料已停用");const recordRoot=realpathSync(join(libraryRoot,"records",recordId));ensure(inside(realpathSync(libraryRoot),recordRoot),"EVIDENCE_PATH_INVALID","原资料目录越界");const metadata=JSON.parse(readFileSync(join(recordRoot,"record.json"),"utf8"));ensure(metadata.id===recordId&&metadata.files?.[slot]?.url===record.url,"EVIDENCE_SOURCE_CHANGED","原资料槽位或地址已变化");const slotRoot=realpathSync(join(recordRoot,slot)),target=realpathSync(join(slotRoot,file));ensure(inside(recordRoot,slotRoot)&&inside(slotRoot,target),"EVIDENCE_PATH_INVALID","原资料文件越界");const stat=statSync(target);ensure(stat.isFile()&&stat.size===record.size,"EVIDENCE_MISSING","原资料缺失或大小已变化");if(typeof record.sourceModifiedAtMs==="number")ensure(stat.mtimeMs===record.sourceModifiedAtMs,"EVIDENCE_CHANGED","原资料已被替换，请重新核验来源");}catch(error){if(error&&typeof error==="object"&&"code" in error&&typeof error.code==="string"&&["ENOENT","ENOTDIR"].includes(error.code))ensure(false,"EVIDENCE_MISSING","原资料文件已缺失");throw error;}
}
