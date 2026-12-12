/** Validate the same container header as the converter, without uploading a second copy. */
export async function previewNativeGlb(source: Blob, signal: AbortSignal): Promise<string> {
  if (source.size < 20 || source.size > 0xffff_ffff) throw new Error("不是完整的 GLB 2.0 文件");
  const header = new DataView(await source.slice(0, 12).arrayBuffer());
  signal.throwIfAborted();
  if (header.getUint32(0) !== 0x676c5446) throw new Error("缺少 GLB glTF 文件标识");
  if (header.getUint32(4, true) !== 2) throw new Error("文件不是 GLB 2.0");
  if (header.getUint32(8, true) !== source.size) throw new Error("GLB 声明长度与实际文件大小不一致");
  return URL.createObjectURL(source);
}
