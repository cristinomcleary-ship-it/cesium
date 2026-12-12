import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FixedSceneRenderer, type FrameImage, type Pose } from './renderer';
import './viewer.css';

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
<header><strong>无人机视频 AR · V2</strong><a href="/">返回工程平台</a><small>模型视觉定位 · 固定场景 · 独立融合</small></header>
<main><aside><span class="badge">开发验证版</span><div id="connection">连接本地计算服务…</div>
<p>先生成固定场景与参考图，再对视频画面求解位姿。未通过定位的画面显示模型原纹理。</p>
<h2>数据准备</h2><div class="actions"><button data-command="doctor">环境诊断</button><button data-command="prepare-scene">准备场景</button><button data-command="extract-frames">提取验证帧</button><button data-command="build-references">生成参考图</button></div>
<h2>视觉定位</h2><div class="field"><label for="time">视频时间</label><input id="time" type="number" min="0" value="10.01" step="0.01"><span>秒</span></div>
<select id="matcher"><option value="aliked-lightglue">ALIKED + LightGlue</option><option value="sift">SIFT · CPU 基线</option></select>
<div class="actions" style="margin-top:12px"><button data-command="localize">定位此帧</button><button data-command="refine">多帧优化</button><button data-command="validate">检查结果</button></div>
<h2>已处理画面</h2><select id="frames"><option value="">尚无位姿结果</option></select><div class="actions" style="margin-top:10px"><button id="load">查看融合</button><button id="base">原始模型</button></div>
<div id="error" role="alert"></div><button id="retry-scene" hidden>重新加载场景</button><h2>任务进度</h2><div id="jobs"></div></aside>
<section id="stage"><canvas id="scene"></canvas><div class="hud"><p id="pose">尚未载入固定场景</p><small id="quality">独立检查点：未提供；绝对地理精度：未验证</small></div><img id="preview" alt="当前定位帧的重投影检查"></section></main>`;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const api = new URLSearchParams(location.search).get('api') || 'http://127.0.0.1:5199';
const artifact = (path: string) => `${api}/artifacts/${path.split(/[\\/]/).map(encodeURIComponent).join('/')}`;
let renderer: FixedSceneRenderer | undefined, controls: OrbitControls | undefined, sceneVersion = '', selectionToken = 0;
let poses: Array<{ path: string; pose: Pose & { metrics?: Record<string, unknown>; artifacts?: Record<string, string>; reasons?: string[] } }> = [];
let camera = new THREE.PerspectiveCamera(55, 1, .1, 10000); camera.up.set(0, 0, 1);
async function json(url: string, init?: RequestInit) {
  const response = await fetch(url, init); const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`); return result;
}
async function post(path: string, body: unknown) { return json(api + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
function error(value: unknown) { $('error').textContent = value instanceof Error ? value.message : String(value); }
type SceneManifest = Parameters<FixedSceneRenderer['load']>[0] & {
  status: string; error?: string; issues?: Array<{ message?: string }>;
};
let desiredVersion = '', loading = false, loadGeneration = 0, failedVersion = '';
const loadButton = $<HTMLButtonElement>('load');
loadButton.disabled = true;
function readyVersion(manifest?: SceneManifest) {
  return manifest?.status === 'ready' && typeof manifest.geometry_version === 'string'
    && manifest.geometry_version.trim() && Array.isArray(manifest.chunks) && manifest.chunks.length
    && manifest.chunks.every(chunk => typeof chunk?.uri === 'string' && chunk.uri.trim()) ? manifest.geometry_version : '';
}
function sceneMessage(message: string) {
  $('pose').textContent = message + (sceneVersion ? ' · 保留上次有效场景 ' + sceneVersion.slice(0, 10) : '');
}
async function updateScene(manifest?: SceneManifest) {
  const version = readyVersion(manifest);
  if (version !== desiredVersion) {
    desiredVersion = version; loadGeneration++; selectionToken++; failedVersion = '';
    $('retry-scene').hidden = true;
    renderer?.cancel(); $('preview').style.display = 'none';
    $('quality').textContent = '独立检查点：未提供；绝对地理精度：未验证';
  }
  if (!version || !manifest) {
    loadButton.disabled = true;
    const reason = manifest?.error || manifest?.issues?.[0]?.message;
    sceneMessage(!manifest ? '尚未载入固定场景' : manifest.status === 'preparing' ? '场景准备尚未完成'
      : '场景准备失败 · ' + (reason || '缺少有效场景清单，请重新准备场景'));
    return;
  }
  if (version === sceneVersion && renderer) {
    if (loadButton.disabled) $('pose').textContent = `固定场景已载入 · ${renderer.triangleCount.toLocaleString()} 个三角面`;
    loadButton.disabled = false;
    return;
  }
  loadButton.disabled = true;
  if (loading || failedVersion === version) return;
  const generation = loadGeneration;
  loading = true;
  sceneMessage('正在载入固定几何与纹理…');
  let next: FixedSceneRenderer | undefined, nextControls: OrbitControls | undefined;
  try {
    // A separate canvas keeps the last usable renderer live until all new
    // chunks, camera controls and the first draw have succeeded.
    const canvas = document.createElement('canvas');
    next = new FixedSceneRenderer(canvas);
    await next.load(manifest, artifact('scene/'));
    if (generation !== loadGeneration) return;
    const latest = await json(api + '/api/status');
    if (generation !== loadGeneration || readyVersion(latest.products['scene/scene_manifest.json']) !== version) return;
    const bounds = new THREE.Box3().setFromObject(next.scene), center = bounds.getCenter(new THREE.Vector3());
    const size = Math.max(30, bounds.getSize(new THREE.Vector3()).length());
    const view = camera.clone();
    view.position.copy(center).add(new THREE.Vector3(size * .4, -size * .5, size * .4)); view.lookAt(center);
    nextControls = new OrbitControls(view, canvas); nextControls.target.copy(center); nextControls.update();
    const w = Math.max(1, $('stage').clientWidth), h = Math.max(1, $('stage').clientHeight);
    view.aspect = w / h; view.updateProjectionMatrix(); next.render(view, w, h);
    const previous = renderer, previousControls = controls;
    canvas.id = 'scene'; $('scene').replaceWith(canvas);
    renderer = next; controls = nextControls; camera = view; sceneVersion = version;
    next = undefined; nextControls = undefined;
    previousControls?.dispose(); previous?.dispose();
    loadButton.disabled = false;
    $('pose').textContent = `固定场景已载入 · ${renderer.triangleCount.toLocaleString()} 个三角面`;
  } catch (problem) {
    if (generation === loadGeneration) {
      failedVersion = version;
      sceneMessage('场景加载失败 · ' + (problem instanceof Error ? problem.message : String(problem)));
      $('retry-scene').hidden = false;
    }
  } finally {
    loading = false; nextControls?.dispose(); next?.dispose();
  }
}
function image(url: string): Promise<HTMLImageElement> { return new Promise((resolve, reject) => { const img = new Image(); img.crossOrigin = 'anonymous'; img.onload = () => resolve(img); img.onerror = () => reject(new Error(`无法读取画面：${url}`)); img.src = url; }); }
async function showSelected() {
  if (loadButton.disabled) return;
  const token = ++selectionToken; renderer?.cancel();
  const selected = poses[Number($<HTMLSelectElement>('frames').value)]; if (!selected || !renderer) return;
  const pose = selected.pose;
  $('pose').textContent = `${pose.status} · PTS ${pose.original_pts} · 帧 ${pose.original_frame_id}`;
  const metrics = pose.metrics || {};
  $('quality').textContent = `内点 ${metrics.inliers ?? '—'} · 覆盖 ${metrics.grid_cells ?? '—'}/12 · 独立检查：${metrics.independent_checkpoints ? '见验证报告' : '未提供'}${pose.reasons?.length ? ' · ' + pose.reasons.join('；') : ''}`;
  if (pose.artifacts?.overlay) { $<HTMLImageElement>('preview').src = artifact(pose.artifacts.overlay); $('preview').style.display = 'block'; }
  if (!['LOCALIZED', 'TRACKED'].includes(pose.status)) return;
  const response = await json(`${api}/api/frame?pts=${pose.original_pts}&profile=${encodeURIComponent(pose.camera_profile_id)}`);
  const bitmap = await image(artifact(response.rectified_path));
  const validMask = response.valid_mask_path ? await image(artifact(response.valid_mask_path)) : undefined;
  if (token !== selectionToken) return;
  await renderer.commit({ ...response, image: bitmap, validMask } as FrameImage, pose);
}
let refreshing = false, refreshAgain = false;
async function refresh() {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try {
    let status;
    try { status = await json(api + '/api/status', { signal: AbortSignal.timeout(15000) }); }
    catch (problem) { $('connection').textContent = '无法读取计算服务状态，请检查“启动 AR V2.cmd”。'; error(problem); return; }
    $('connection').textContent = `已连接 · ${status.input_names.video_path}`;
    void updateScene(status.products['scene/scene_manifest.json']).catch(error);
    const active = status.jobs.some((job: any) => ['RUNNING', 'QUEUED'].includes(job.status));
    document.querySelectorAll<HTMLButtonElement>('button[data-command]').forEach(button => button.disabled = active);
    $('jobs').replaceChildren();
    for (const job of status.jobs.slice(0, 8)) {
      const item = document.createElement('div'); item.className = 'job';
      const label = document.createElement('div'); label.textContent = `${job.command} · ${job.status} · ${job.phase || ''}`; item.append(label);
      if (job.progress) { const progress = document.createElement('progress'); progress.max = job.progress.total || 1; progress.value = job.progress.completed || 0; item.append(progress); }
      if (job.result_summary) {
        const summary = job.result_summary, outcome = summary.acceptance_status || summary.status;
        const labels: Record<string, string> = { LOCALIZED: '已获得视觉位姿', DEGRADED: '定位退化，保留原纹理', LOST: '定位失败，保留原纹理', NOT_OBSERVABLE: '有效定位帧不足，尚未优化', NOT_EVALUATED: '缺少独立检查点，尚未验收', PASS: '独立检查通过', FAIL: '独立检查未通过' };
        if (outcome && labels[outcome]) { const detail = document.createElement('div'); detail.textContent = `结果：${labels[outcome]}`; item.append(detail); }
      }
      if (job.error) { const detail = document.createElement('div'); detail.textContent = job.error; item.append(detail); }
      if (job.can_cancel !== false && ['RUNNING', 'QUEUED'].includes(job.status)) { const cancel = document.createElement('button'); cancel.textContent = '取消任务'; cancel.onclick = () => post('/api/cancel', { job_id: job.job_id }).then(refresh).catch(error); item.append(cancel); }
      $('jobs').append(item);
    }
    const result = await json(api + '/api/poses', { signal: AbortSignal.timeout(15000) });
    const prior = poses[$<HTMLSelectElement>('frames').selectedIndex]?.path;
    poses = result.poses;
    if (poses.length) {
      $<HTMLSelectElement>('frames').replaceChildren(...poses.map((item, index) => { const option = document.createElement('option'); option.value = String(index); option.textContent = `${item.pose.original_frame_id} · ${item.pose.status}`; return option; }));
      $<HTMLSelectElement>('frames').selectedIndex = Math.max(poses.findIndex(item => item.path === prior), 0);
    } else $('frames').replaceChildren(new Option('尚无位姿结果', ''));
  } catch (problem) { error('读取计算结果失败 · ' + (problem instanceof Error ? problem.message : String(problem))); }
  finally {
    refreshing = false;
    if (refreshAgain) { refreshAgain = false; void refresh(); }
  }
}
document.querySelectorAll<HTMLButtonElement>('button[data-command]').forEach(button => button.onclick = async () => {
  $('error').textContent = ''; try { await post('/api/jobs', { command: button.dataset.command, time: Number($<HTMLInputElement>('time').value), matcher: $<HTMLSelectElement>('matcher').value }); await refresh(); } catch (problem) { error(problem); }
});
$('load').onclick = () => showSelected().catch(error);
$('retry-scene').onclick = () => { failedVersion = ''; $('retry-scene').hidden = true; void refresh(); };
$('base').onclick = () => { selectionToken++; renderer?.cancel(); $('preview').style.display = 'none'; if (!loadButton.disabled) $('pose').textContent = '显示固定模型原纹理'; };
function animate() { requestAnimationFrame(animate); if (!renderer) return; const stage = $('stage'); const width = stage.clientWidth, height = stage.clientHeight; camera.aspect = width / height; camera.updateProjectionMatrix(); controls?.update(); renderer.render(camera, width, height); }
animate(); void refresh(); window.setInterval(() => void refresh(), 2500);
