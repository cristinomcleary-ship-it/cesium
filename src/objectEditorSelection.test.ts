import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { CustomDataSource } from 'cesium';

registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: 'export {};' } : next(url, context);
} });
const { MarkupTools } = await import('./markupTools.ts');

function controls() {
  const section = { tagName: 'DETAILS', open: false, parentElement: null };
  const fields = new Map<string, { value: string; checked: boolean; parentElement: typeof section; focused: boolean; focus(): void; scrollIntoView(): void }>();
  const field = (id: string) => {
    if (!fields.has(id)) fields.set(id, { value: '', checked: false, parentElement: section, focused: false, focus() { this.focused = true; }, scrollIntoView() {} });
    return fields.get(id)!;
  };
  return { field, section };
}

test('markup selection uses the existing object and reveals the editor; drawing and pending textures stay intact', () => {
  const c = controls(), source = new CustomDataSource('markup-selection');
  source.entities.add({ id: 'markup-a' }); source.entities.add({ id: 'markup-b' });
  const records = [{ id: 'markup-a', name: '同名标绘' }, { id: 'markup-b', name: '同名标绘' }];
  const instance = Object.assign(Object.create(MarkupTools.prototype), {
    records, dataSource: source, viewer: { isDestroyed: () => false, selectedEntity: undefined }, disposed: false,
    drawingKind: null, redrawId: null, pendingTexture: null, textureSelectionPromise: null,
    fillForm(record: { name: string }) { c.field('#markupName').value = record.name; }, render() {},
  }) as InstanceType<typeof MarkupTools>;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: c.field } });
  try {
    instance.selectDisplayObject('markup-b');
    assert.equal((instance as unknown as { selectedId: string }).selectedId, 'markup-b');
    assert.equal(c.section.open, true);
    assert.equal(c.field('#markupName').focused, true);
    assert.equal((instance as unknown as { viewer: { selectedEntity: { id: string } } }).viewer.selectedEntity.id, 'markup-b');
    c.field('#markupName').value = '未完成绘制';
    Object.assign(instance, { drawingKind: 'polygon' });
    assert.throws(() => instance.selectDisplayObject('markup-a'), /完成或取消/);
    Object.assign(instance, { drawingKind: null, pendingTexture: { id: 'texture-a' } });
    assert.throws(() => instance.selectDisplayObject('markup-a'), /贴图编辑/);
    Object.assign(instance, { pendingTexture: null });
    assert.throws(() => instance.selectDisplayObject('missing'), /已删除/);
    assert.equal(c.field('#markupName').value, '未完成绘制');
    assert.equal(records.length, 2);
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});
