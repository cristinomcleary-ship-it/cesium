import {
  Cartesian3, Cartographic, GeometryInstance, HeadingPitchRoll, Material, MaterialAppearance, Math as CesiumMath, Matrix3,
  Matrix4, PerspectiveFrustum, PlaneGeometry, Primitive, SceneMode, Transforms, type Viewer,
} from 'cesium';
import { LiveCameraFrames, liveCameraBoundary } from './liveCameraFrames';
import { validateLiveCameraPose, type LiveCameraPose } from './liveCameraTypes';

export type { LiveCameraPose } from './liveCameraTypes';
export type LiveCameraStatus = 'connecting' | 'live' | 'error';
type StatusCallback = (status: LiveCameraStatus, message?: string) => void;
export type LiveCameraProjectionLayout = { x: number; y: number; width: number; height: number };
type OpenOptions = { imageCanvas?: HTMLCanvasElement; spatial?: boolean; navigate?: boolean };
const defaultLayout: LiveCameraProjectionLayout = { x: .25, y: .25, width: .5, height: .5 };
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

function cameraBasis(pose: LiveCameraPose): CameraBasis {
  const radians = CesiumMath.toRadians;
  const position = Cartesian3.fromDegrees(pose.longitude, pose.latitude, pose.height);
  // Cesium Camera heading starts at north; the HPR transform's native X axis starts at east.
  const orientation = new HeadingPitchRoll(radians(pose.heading) - CesiumMath.PI_OVER_TWO, radians(pose.pitch), radians(pose.roll));
  const axes = Matrix4.getMatrix3(Transforms.headingPitchRollToFixedFrame(position, orientation), new Matrix3());
  const direction = Matrix3.getColumn(axes, 0, new Cartesian3());
  const up = Matrix3.getColumn(axes, 2, new Cartesian3());
  return { position, direction, right: Cartesian3.cross(direction, up, new Cartesian3()), up };
}

// The layout is relative to the calibrated camera's frustum. Once placed, the image
// remains fixed in world coordinates while the user navigates around the scene.
function imagePlane(basis: CameraBasis, pose: LiveCameraPose, viewportAspect: number, frameAspect: number, layout: LiveCameraProjectionLayout) {
  const span = 2 * pose.distance * Math.tan(CesiumMath.toRadians(pose.fov) / 2);
  const viewWidth = span * Math.min(1, viewportAspect), viewHeight = span * Math.min(1, 1 / viewportAspect);
  const width = Math.min(viewWidth * layout.width, viewHeight * layout.height * frameAspect);
  const rotation = Matrix3.clone(Matrix3.IDENTITY);
  Matrix3.setColumn(rotation, 0, basis.right, rotation);
  Matrix3.setColumn(rotation, 1, basis.up, rotation);
  Matrix3.setColumn(rotation, 2, Cartesian3.negate(basis.direction, new Cartesian3()), rotation);
  const centre = Cartesian3.multiplyByScalar(basis.direction, pose.distance, new Cartesian3());
  Cartesian3.add(basis.position, centre, centre);
  const horizontal = viewWidth * (layout.x + layout.width / 2 - .5);
  const vertical = viewHeight * (.5 - layout.y - layout.height / 2);
  Cartesian3.add(centre, Cartesian3.multiplyByScalar(basis.right, horizontal, new Cartesian3()), centre);
  Cartesian3.add(centre, Cartesian3.multiplyByScalar(basis.up, vertical, new Cartesian3()), centre);
  const matrix = Matrix4.fromRotationTranslation(rotation, centre);
  return Matrix4.multiplyByScale(matrix, new Cartesian3(width, width / frameAspect, 1), matrix);
}

export class LiveCameraProjection {
  private active?: AbortController;
  private primitive?: Primitive;
  private material?: ImageMaterial;
  private canvas?: HTMLCanvasElement;
  private timer?: number;
  private pose?: LiveCameraPose;
  private basis?: CameraBasis;
  private spatial = false;
  private hasFrame = false;
  private layout = defaultLayout;
  private viewportAspect = 0;

  constructor(private readonly viewer: Viewer) {}

  open(cameraId: string, pose: LiveCameraPose | undefined, onStatus: StatusCallback, options: OpenOptions = {}): void {
    this.close();
    this.pose = pose === undefined ? undefined : validateLiveCameraPose(pose);
    this.spatial = options.spatial ?? true;
    const navigate = options.navigate ?? true;
    if (!this.pose && (this.spatial || navigate)) throw new Error('请先设置摄像头机位。');
    this.basis = this.pose && cameraBasis(this.pose);
    if (navigate) this.focus();
    this.canvas = options.imageCanvas ?? document.createElement('canvas');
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
      const first = !this.hasFrame;
      this.showFrame(frame);
      watchdog();
      if (first) onStatus('live');
    }).catch(error => fail(error instanceof Error ? error.message : '现场视频播放失败。'));
  }

  focus(): void {
    const pose = this.pose, basis = this.basis;
    if (!pose || !basis) throw new Error('请先设置摄像头机位。');
    const frustum = perspective(this.viewer);
    this.viewer.camera.cancelFlight();
    this.viewer.camera.setView({ destination: basis.position,
      orientation: { heading: CesiumMath.toRadians(pose.heading), pitch: CesiumMath.toRadians(pose.pitch), roll: CesiumMath.toRadians(pose.roll) },
      endTransform: Matrix4.IDENTITY });
    frustum.fov = CesiumMath.toRadians(pose.fov);
    frustum.near = Math.min(frustum.near, pose.distance / 2);
    this.viewer.scene.requestRender();
  }

  setSpatial(enabled: boolean): void {
    if (enabled && !this.pose) throw new Error('请先设置摄像头机位。');
    if (this.spatial === enabled) return;
    this.spatial = enabled;
    if (enabled && this.hasFrame) this.updateSurface();
    else this.removeSurface();
    this.viewer.scene.requestRender();
  }

  setSpatialLayout(layout: LiveCameraProjectionLayout): void {
    if (![layout.x, layout.y, layout.width, layout.height].every(Number.isFinite) || layout.width <= 0 || layout.height <= 0) return;
    this.layout = { ...layout };
    if (this.primitive) {
      this.updateSurface(true);
      this.viewer.scene.requestRender();
    }
  }

  private async receive(cameraId: string, session: AbortController, draw: (frame: ImageBitmap) => void) {
    const response = await fetch(`/api/live-cameras/${encodeURIComponent(cameraId)}/stream`, {
      signal: session.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok || !response.body) {
      if (response.status === 403 || response.status === 401) throw new Error('当前账号无法观看现场视频。');
      if (response.status === 429) throw new Error('监控播放连接已达上限，关闭一路后可重试。');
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

  private updateSurface(layoutChanged = false): void {
    const canvas = this.canvas;
    if (!canvas || !this.pose || !this.basis) return;
    const { scene } = this.viewer;
    const viewportAspect = scene.drawingBufferWidth / Math.max(1, scene.drawingBufferHeight);
    if (this.primitive && !layoutChanged && this.viewportAspect === viewportAspect) return;
    this.viewportAspect = viewportAspect;
    const matrix = imagePlane(this.basis, this.pose, viewportAspect, canvas.width / canvas.height, this.layout);
    if (this.primitive) this.primitive.modelMatrix = matrix;
    else {
      const material = Material.fromType('Image', { image: canvas });
      this.material = material;
      this.primitive = scene.primitives.add(new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: new PlaneGeometry({ vertexFormat: MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat }),
        }),
        modelMatrix: matrix, asynchronous: false, allowPicking: false,
        // A monitor's optical image remains visible even when nearby terrain or a model
        // cuts across the chosen focal plane. It neither writes depth nor intercepts picks.
        appearance: new MaterialAppearance({ material, flat: true, translucent: true,
          renderState: { depthTest: { enabled: false }, depthMask: false } }),
      }));
    }
  }

  private showFrame(frame: ImageBitmap) {
    const canvas = this.canvas!;
    if (canvas.width !== frame.width || canvas.height !== frame.height) {
      this.removeSurface();
      canvas.width = frame.width;
      canvas.height = frame.height;
    }
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('浏览器未能建立现场视频画面。');
    context.drawImage(frame, 0, 0);
    this.hasFrame = true;
    if (!this.spatial) return;
    this.updateSurface();
    // Material allocates its GPU texture from the canvas on first render. Reuse it
    // for subsequent frames rather than allocating a new texture for each JPEG.
    const texture = this.material?._textures?.image;
    if (texture && texture !== this.material?._defaultTexture && texture.width === frame.width && texture.height === frame.height) {
      texture.copyFrom({ source: canvas });
    }
    this.viewer.scene.requestRender();
  }

  private removeSurface() {
    if (this.primitive) this.viewer.scene.primitives.remove(this.primitive);
    if (this.material && !this.material.isDestroyed()) this.material.destroy();
    this.primitive = undefined;
    this.material = undefined;
  }

  close(): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.active?.abort();
    this.active = undefined;
    this.removeSurface();
    // An externally mounted monitor canvas must release its last private frame too.
    if (this.canvas) { this.canvas.width = 0; this.canvas.height = 0; }
    this.canvas = undefined;
    this.pose = undefined;
    this.basis = undefined;
    this.spatial = false;
    this.hasFrame = false;
    this.layout = defaultLayout;
    this.viewportAspect = 0;
    if (!this.viewer.isDestroyed()) this.viewer.scene.requestRender();
  }
}
