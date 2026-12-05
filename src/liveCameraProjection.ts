import {
  Cartesian3, Cartographic, GeometryInstance, Material, MaterialAppearance, Math as CesiumMath, Matrix3,
  Matrix4, PerspectiveFrustum, PlaneGeometry, Primitive, SceneMode, type Viewer,
} from 'cesium';
import { LiveCameraFrames, liveCameraBoundary } from './liveCameraFrames';
import { validateLiveCameraPose, type LiveCameraPose } from './liveCameraTypes';

export type { LiveCameraPose } from './liveCameraTypes';
export type LiveCameraStatus = 'connecting' | 'live' | 'error';
type StatusCallback = (status: LiveCameraStatus, message?: string) => void;
type CameraBasis = { position: Cartesian3; direction: Cartesian3; right: Cartesian3; up: Cartesian3 };
type CanvasTexture = { width: number; height: number; copyFrom(options: { source: HTMLCanvasElement }): void };
type ImageMaterial = Material & { _textures?: { image?: CanvasTexture }; _defaultTexture?: CanvasTexture };

function perspective(viewer: Viewer): PerspectiveFrustum & { fov: number; aspectRatio: number } {
  const frustum = viewer.camera.frustum;
  if (viewer.scene.mode !== SceneMode.SCENE3D || !(frustum instanceof PerspectiveFrustum)
    || frustum.fov === undefined || frustum.aspectRatio === undefined) {
    throw new Error('请切换至三维透视视图使用现场机位。');
  }
  return frustum as PerspectiveFrustum & { fov: number; aspectRatio: number };
}

export function captureLiveCameraPose(viewer: Viewer): LiveCameraPose {
  const frustum = perspective(viewer);
  const camera = viewer.camera;
  const position = Cartographic.fromCartesian(camera.positionWC);
  return validateLiveCameraPose({
    longitude: CesiumMath.toDegrees(position.longitude), latitude: CesiumMath.toDegrees(position.latitude),
    height: position.height, heading: CesiumMath.toDegrees(camera.heading), pitch: CesiumMath.toDegrees(camera.pitch),
    roll: CesiumMath.toDegrees(camera.roll), fov: CesiumMath.toDegrees(frustum.fov), distance: 10,
  });
}

// The optical centre and all three axes stay fixed in ECEF when the viewer moves.
// The saved FOV spans the longer sensor dimension, just as Cesium's perspective FOV does.
function imagePlane(basis: CameraBasis, pose: LiveCameraPose, aspect: number) {
  const span = 2 * pose.distance * Math.tan(CesiumMath.toRadians(pose.fov) / 2);
  const width = span * Math.min(1, aspect), height = span * Math.min(1, 1 / aspect);
  const rotation = Matrix3.clone(Matrix3.IDENTITY);
  Matrix3.setColumn(rotation, 0, basis.right, rotation);
  Matrix3.setColumn(rotation, 1, basis.up, rotation);
  Matrix3.setColumn(rotation, 2, Cartesian3.negate(basis.direction, new Cartesian3()), rotation);
  const centre = Cartesian3.multiplyByScalar(basis.direction, pose.distance, new Cartesian3());
  Cartesian3.add(basis.position, centre, centre);
  const matrix = Matrix4.fromRotationTranslation(rotation, centre);
  Matrix4.multiplyByScale(matrix, new Cartesian3(width, height, 1), matrix);
  return { matrix, width, height };
}

export class LiveCameraProjection {
  private active?: AbortController;
  private primitive?: Primitive;
  private material?: ImageMaterial;
  private canvas?: HTMLCanvasElement;
  private timer?: number;

  constructor(private readonly viewer: Viewer) {}

  open(cameraId: string, pose: LiveCameraPose, onStatus: StatusCallback): void {
    this.close();
    const frustum = perspective(this.viewer);
    const position = validateLiveCameraPose(pose);
    const radians = CesiumMath.toRadians;
    const camera = this.viewer.camera;
    camera.cancelFlight();
    camera.setView({
      destination: Cartesian3.fromDegrees(position.longitude, position.latitude, position.height),
      orientation: { heading: radians(position.heading), pitch: radians(position.pitch), roll: radians(position.roll) },
      endTransform: Matrix4.IDENTITY,
    });
    frustum.fov = radians(position.fov);
    frustum.near = Math.min(frustum.near, position.distance / 2);
    const basis = { position: camera.positionWC.clone(), direction: camera.directionWC.clone(),
      up: camera.upWC.clone(), right: camera.rightWC.clone() };
    const session = new AbortController();
    this.active = session;
    const fail = (message: string) => {
      if (this.active !== session) return;
      this.close();
      onStatus('error', message);
    };
    const watchdog = () => {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => fail('连接现场摄像头超时，请检查视频源后重试。'), 25000);
    };
    watchdog();
    this.viewer.scene.requestRender();
    onStatus('connecting');
    void this.receive(cameraId, session, (frame) => {
      const first = !this.primitive;
      this.showFrame(frame, position, basis);
      watchdog();
      if (first) onStatus('live');
    }).catch(error => fail(error instanceof Error ? error.message : '现场视频播放失败。'));
  }

  private async receive(cameraId: string, session: AbortController, draw: (frame: ImageBitmap) => void) {
    const response = await fetch(`/api/live-cameras/${encodeURIComponent(cameraId)}/stream`, {
      signal: session.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok || !response.body) {
      if (response.status === 403 || response.status === 401) throw new Error('当前账号无法观看现场视频。');
      throw new Error('无法连接现场视频，请检查视频源后重试。');
    }
    const parser = new LiveCameraFrames(liveCameraBoundary(response.headers.get('content-type')));
    const reader = response.body.getReader();
    try {
      while (!session.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) throw new Error('现场视频已断开，请重试。');
        for (const bytes of parser.push(value)) {
          if (session.signal.aborted) return;
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
          try { if (!session.signal.aborted) draw(bitmap); }
          finally { bitmap.close(); }
        }
      }
    } finally { reader.releaseLock(); }
  }

  private showFrame(frame: ImageBitmap, pose: LiveCameraPose, basis: CameraBasis) {
    const { scene } = this.viewer;
    let canvas = this.canvas;
    if (!canvas || frame.width !== canvas.width || frame.height !== canvas.height) {
      this.removeSurface();
      canvas = document.createElement('canvas');
      canvas.width = frame.width;
      canvas.height = frame.height;
      this.canvas = canvas;
      const geometry = imagePlane(basis, pose, frame.width / frame.height);
      const material = Material.fromType('Image', { image: canvas });
      this.material = material;
      this.primitive = scene.primitives.add(new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: new PlaneGeometry({ vertexFormat: MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat }),
        }),
        modelMatrix: geometry.matrix, asynchronous: false, allowPicking: false,
        // A monitor's optical image remains visible even when nearby terrain or a model
        // cuts across the chosen focal plane. It neither writes depth nor intercepts picks.
        appearance: new MaterialAppearance({ material, flat: true, translucent: true,
          renderState: { depthTest: { enabled: false }, depthMask: false } }),
      }));
      // Contain the complete frame if the camera's sensor and desktop have different aspects.
      const frustum = perspective(this.viewer), aspect = frustum.aspectRatio;
      const span = Math.max(geometry.width / Math.min(1, aspect), geometry.height / Math.min(1, 1 / aspect));
      frustum.fov = 2 * Math.atan(span / (2 * pose.distance));
    }
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('浏览器未能建立现场视频画面。');
    context.drawImage(frame, 0, 0);
    // Material allocates its GPU texture from the canvas on first render. Reuse it
    // for subsequent frames rather than allocating a new texture for each JPEG.
    const texture = this.material?._textures?.image;
    if (texture && texture !== this.material?._defaultTexture && texture.width === frame.width && texture.height === frame.height) {
      texture.copyFrom({ source: canvas });
    }
    scene.requestRender();
  }

  private removeSurface() {
    if (this.primitive) this.viewer.scene.primitives.remove(this.primitive);
    if (this.material && !this.material.isDestroyed()) this.material.destroy();
    this.primitive = undefined;
    this.material = undefined;
    this.canvas = undefined;
  }

  close(): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.active?.abort();
    this.active = undefined;
    this.removeSurface();
    if (!this.viewer.isDestroyed()) this.viewer.scene.requestRender();
  }
}
