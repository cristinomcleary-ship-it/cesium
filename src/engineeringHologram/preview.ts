import { readGlbJson } from '../engineeringComponents/catalog';
import { measureHologramGeometry, type HologramPreviewMesh } from './measurements';
import type { PreparedHologram } from './resources';
import type { HologramResource } from '../constructionProgress/types';

type PreviewData = { unitId: string; modelSha256: string; sourceModelRevision: string; center: number[]; meshes: HologramPreviewMesh[] };
/** Runs in an opaque-origin iframe with no network, credentials, storage, navigation or parent APIs. */
function previewRuntime(data: PreviewData): void {
  const canvas = document.querySelector('canvas')!, context = canvas.getContext('2d')!;
  const select = document.querySelector('select')!, status = document.querySelector<HTMLElement>('[data-preview-status]')!;
  const title = document.querySelector<HTMLElement>('[data-preview-title]')!;
  title.textContent = data.unitId + ' · 结构网页预览';
  document.querySelector<HTMLElement>('[data-preview-source]')!.textContent = '平台只读预览 · 原 GLB 实际三角线框 · ' + data.sourceModelRevision + ' · SHA256 ' + data.modelSha256;
  for (const mesh of data.meshes) { const option = document.createElement('option'); option.value = mesh.componentId; option.textContent = mesh.componentId; select.append(option); }
  let yaw = -0.6, pitch = 0.45, zoom = 1, pending = false, active = false, lastX = 0, lastY = 0;
  let radius = 1;
  for (const mesh of data.meshes) for (let i = 0; i < mesh.positions.length; i += 3) radius = Math.max(radius, Math.hypot(mesh.positions[i] - data.center[0], mesh.positions[i + 1] - data.center[1], mesh.positions[i + 2] - data.center[2]));
  const draw = () => {
    pending = false; const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio)); canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    const width = canvas.width, height = canvas.height, scale = Math.min(width, height) * 0.42 * zoom / radius;
    context.fillStyle = '#08141e'; context.fillRect(0, 0, width, height); context.lineWidth = ratio * 0.7;
    let triangles = 0, count = 0;
    for (const mesh of data.meshes) {
      if (select.value && mesh.componentId !== select.value) continue; count++; triangles += mesh.indices.length / 3;
      const points: [number, number][] = [];
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const x = mesh.positions[i] - data.center[0], y = mesh.positions[i + 1] - data.center[1], z = mesh.positions[i + 2] - data.center[2];
        const rx = x * Math.cos(yaw) - y * Math.sin(yaw), ry = x * Math.sin(yaw) + y * Math.cos(yaw);
        points.push([width / 2 + rx * scale, height / 2 - (z * Math.cos(pitch) - ry * Math.sin(pitch)) * scale]);
      }
      context.strokeStyle = select.value ? '#80ffdf' : '#31a9c3'; context.beginPath();
      for (let i = 0; i < mesh.indices.length; i += 3) {
        const a = points[mesh.indices[i]], b = points[mesh.indices[i + 1]], c = points[mesh.indices[i + 2]];
        context.moveTo(a[0], a[1]); context.lineTo(b[0], b[1]); context.lineTo(c[0], c[1]); context.lineTo(a[0], a[1]);
      }
      context.stroke();
    }
    status.textContent = count + ' 件 · ' + triangles.toLocaleString() + ' 个原始三角面 · 拖动旋转，滚轮缩放';
    canvas.dataset.triangles = String(triangles); canvas.dataset.components = String(count);
  };
  const schedule = () => { if (!pending) { pending = true; requestAnimationFrame(draw); } };
  canvas.addEventListener('pointerdown', event => { active = true; lastX = event.clientX; lastY = event.clientY; canvas.setPointerCapture(event.pointerId); });
  canvas.addEventListener('pointermove', event => { if (!active) return; yaw += (event.clientX - lastX) / 160; pitch = Math.max(-1.5, Math.min(1.5, pitch + (event.clientY - lastY) / 160)); lastX = event.clientX; lastY = event.clientY; schedule(); });
  canvas.addEventListener('pointerup', () => { active = false; }); canvas.addEventListener('pointercancel', () => { active = false; });
  canvas.addEventListener('wheel', event => { event.preventDefault(); zoom = Math.max(0.1, Math.min(20, zoom * Math.exp(-event.deltaY / 800))); schedule(); }, { passive: false });
  select.addEventListener('change', schedule);
  document.querySelector('button')!.addEventListener('click', () => { yaw = -0.6; pitch = 0.45; zoom = 1; select.value = ''; schedule(); });
  window.addEventListener('resize', schedule); schedule();
}
/** Native preview is generated only from already authenticated, hash-verified, component-bound source geometry. */
export function createHologramPreviewDocument(prepared: PreparedHologram, resource: HologramResource): string {
  if (prepared.structure.unitId !== resource.unitId) throw new Error('网页预览单元不匹配。');
  const geometry = measureHologramGeometry(prepared.bytes, readGlbJson(prepared.bytes), prepared.bindings, resource.assetFingerprint, true);
  const payload: PreviewData = { unitId: resource.unitId, modelSha256: resource.modelSha256, sourceModelRevision: resource.sourceModelRevision, center: geometry.center, meshes: geometry.previewMeshes! };
  const serialized = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  if (serialized.length > 32 * 1024 * 1024) throw new Error('当前单元超过独立网页预览预算，请使用场景全息视图。');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>工程结构网页预览</title><style>html,body{height:100%;margin:0;background:#08141e;color:#d9f4ff;font:13px system-ui}body{display:flex;flex-direction:column}header{padding:12px}h1{font-size:17px;margin:0 0 8px}small{display:block;overflow-wrap:anywhere;color:#91b8c7;margin-bottom:8px}select,button{background:#173b4b;color:white;border:1px solid #497080;border-radius:4px;padding:6px}canvas{width:100%;min-height:200px;flex:1;touch-action:none}footer{padding:10px;color:#aad7e7}</style>
  <body data-engineering-preview><header><h1 data-preview-title></h1><small data-preview-source></small><select aria-label="预览构件"><option value="">全部构件</option></select> <button>恢复视角</button></header><canvas aria-label="原 GLB 结构线框"></canvas><footer data-preview-status></footer>
  <script>(${previewRuntime.toString()})(${serialized})</script></body></html>`;
}
