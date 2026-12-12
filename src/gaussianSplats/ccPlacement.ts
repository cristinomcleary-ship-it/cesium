/** A browser file input cannot read a sibling directory. Pair the one GLB
 * referenced by CC using the user's selected folder, never just its basename. */
export async function readCcFolder(files: File[]): Promise<{ file: File; matrix: number[] }> {
  const manifests = files.filter(file => /^[^/]+\/tileset\.json$/i.test(file.webkitRelativePath));
  if (manifests.length !== 1) throw new Error('请选择同时包含 tileset.json 和 0 文件夹的 CC 成果目录。');
  const manifest = manifests[0];
  const useLocal = '多瓦片或大型目录请通过本机路径加载完整的 tileset.json。';
  if (manifest.size > 16 * 1024 * 1024) throw new Error(useLocal);
  const text = await manifest.text();
  let doc;
  try { doc = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('CC 成果目录中的 tileset.json 格式无效。'); }
  const root = doc?.root;
  const uri = root?.content?.uri ?? root?.content?.url;
  if (typeof uri !== 'string' || root.children?.length || root.contents?.length) throw new Error(useLocal);
  const matrix = root.transform;
  if (doc.asset?.extras?.ion?.georeferenced === false ||
      !Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(Number.isFinite)) {
    throw new Error('缺少有效的 CC 地理配准矩阵。可改用单文件导入并手动放置。');
  }
  let path: string;
  try { path = decodeURIComponent(uri.split(/[?#]/, 1)[0]).replaceAll('\\', '/').replace(/^\.\//, ''); }
  catch { throw new Error('tileset.json 中的 GLB 路径编码无效。'); }
  if (!/\.glb$/i.test(path) || path.includes(':') || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('请选择使用相对 GLB 路径的 CC 成果目录。');
  }
  const expected = manifest.webkitRelativePath.split('/')[0] + '/' + path;
  const matches = files.filter(file => file.webkitRelativePath === expected);
  if (matches.length !== 1) throw new Error('找不到 tileset.json 指定的 GLB，请检查 CC 成果目录是否完整。');
  return { file: matches[0], matrix };
}
