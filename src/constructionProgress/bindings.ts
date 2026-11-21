import { createEngineeringModelBindings, type EngineeringBinding, type EngineeringCatalog } from '../engineeringComponents/catalog';
import { controlledEngineeringBytes, type EngineeringAssetManifest, type EngineeringInstance } from '../engineeringComponents/controller';
/** Verify every displayed instance independently; matching filenames or hashes alone never assign a business scope. */
export async function verifyProgressInstance(instance: EngineeringInstance, catalog: EngineeringCatalog, manifest: EngineeringAssetManifest, signal: AbortSignal): Promise<readonly EngineeringBinding[]> {
  const bytes = await controlledEngineeringBytes(instance.url, signal);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  const unit = hash === manifest.fullModel.sha256 ? undefined : manifest.units.find(item => item.sha256 === hash);
  if (hash !== manifest.fullModel.sha256 && !unit) throw new Error(`${instance.name} 的实际模型与工程版本不一致`);
  const header = new DataView(bytes);
  if (bytes.byteLength < 28 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength
    || header.getUint32(16, true) !== 0x4e4f534a || header.getUint32(12, true) > bytes.byteLength - 20) throw new Error('工程模型GLB内容不完整');
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, header.getUint32(12, true))));
  return createEngineeringModelBindings(catalog, json, unit ? { unitId: unit.id } : {}).bindings.filter(item => catalog.itemsById.get(item.componentId)?.kind === 'component');
}