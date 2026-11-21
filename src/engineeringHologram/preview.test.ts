import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngineeringModelBindings, parseEngineeringCatalog, parseEngineeringStructure } from '../engineeringComponents/catalog.ts';
import { automaticAnnotation, dimensionLabel, measureHologramGeometry } from './measurements.ts';
import { createHologramPreviewDocument } from './preview.ts';
import { syntheticHologramFixture } from './fixtures.ts';
import type { HologramResource } from '../constructionProgress/types.ts';

test('a measured 60 m source retains geometry while display/design independently state 45 m', () => {
  const source = syntheticHologramFixture(10), catalog = parseEngineeringCatalog(source.catalog, { assetFingerprint: 'a'.repeat(64) });
  const bindings = createEngineeringModelBindings(catalog, source.raw, { unitId: 'TEST' }), before = new Uint8Array(source.bytes).slice();
  const geometry = measureHologramGeometry(source.bytes, source.raw, bindings, catalog.fingerprint);
  const measurement = geometry.components.get('pile')!.measurements[2]; assert.ok(Math.abs(measurement.value - 60) < 1e-10);
  const value = automaticAnnotation(measurement); value.displayValue = 45; value.design = { value: 45, unit: 'm', source: 'synthetic verified drawing', verified: true };
  assert.match(dimensionLabel(value), /45 m.*人工展示/); assert.ok(Math.abs(value.automatic!.value - 60) < 1e-10); assert.equal(value.design.value, 45);
  assert.deepEqual(new Uint8Array(source.bytes), before); value.displayValue = null; assert.match(dimensionLabel(value), /60 m.*模型量测/);
});

test('native webpage contains every real indexed triangle and escapes source labels out of HTML/script context', () => {
  const source = syntheticHologramFixture(), catalog = parseEngineeringCatalog(source.catalog, { assetFingerprint: 'a'.repeat(64) });
  const bindings = createEngineeringModelBindings(catalog, source.raw, { unitId: 'TEST' }), geometry = measureHologramGeometry(source.bytes, source.raw, bindings, catalog.fingerprint);
  const prepared = { bytes: source.bytes, structure: parseEngineeringStructure(source.structure, catalog, 'TEST'), bindings, geometry };
  const resource: HologramResource = { resourceId: 'r', projectId: 'p', scopeId: 's', assetFingerprint: catalog.fingerprint, unitId: 'TEST', componentIds: ['pile', 'column'],
    sourceModelRevision: '</script><script>alert(1)</script>', modelUrl: '/__engineering-components/model.glb', structureUrl: '/__engineering-components/structure.json',
    modelSha256: 'b'.repeat(64), structureSha256: 'c'.repeat(64), revision: 1, updatedAt: '', updatedBy: 'fixture' };
  const document = createHologramPreviewDocument(prepared, resource);
  assert.match(document, /平台只读预览/); assert.ok(!document.includes('</script><script>alert(1)</script>'));
  const preview = measureHologramGeometry(source.bytes, source.raw, bindings, catalog.fingerprint, true);
  assert.equal(preview.previewMeshes!.length, 2); assert.equal(preview.previewMeshes!.reduce((count, mesh) => count + mesh.indices.length / 3, 0), 24);
  assert.ok(preview.previewMeshes!.every(mesh => mesh.positions.length === 8 * 3), 'only referenced actual vertices; no AABB substitute');
  assert.equal(geometry.previewMeshes, undefined, 'preview geometry is prepared only on demand');
  assert.throws(() => createHologramPreviewDocument(prepared, { ...resource, unitId: 'wrong' }), /不匹配/);
});
