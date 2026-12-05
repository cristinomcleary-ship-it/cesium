import { Matrix4, SceneMode, type Entity, type Viewer } from 'cesium';
import { capturePresentationCamera, restorePresentationCamera, type PresentationCamera } from './presentationCameraSnapshot';

export class LiveCameraNavigation {
  private original?: PresentationCamera;
  private beforeProjection3D?: PresentationCamera;
  private tracked?: Entity;
  private removeTrackingRestore?: () => void;
  private changingMode = false;

  constructor(private readonly viewer: Viewer, private readonly persistence: { begin(): void; end(): void }) {}

  get isChangingMode(): boolean { return this.changingMode; }

  enter(): void {
    if (this.original) return;
    const { scene, camera } = this.viewer;
    if (scene.mode === SceneMode.MORPHING) throw new Error('场景正在切换，请稍后重试。');
    this.cancelTrackingRestore();
    camera.cancelFlight();
    const original = capturePresentationCamera(this.viewer);
    this.persistence.begin();
    this.original = original;
    this.tracked = this.viewer.trackedEntity;
    try {
      // Clearing tracking resets the reference frame. The snapshot above must
      // precede this change so the user's offset relative to the entity survives.
      if (this.tracked) this.viewer.trackedEntity = undefined;
      this.changeMode(SceneMode.SCENE3D);
      this.beforeProjection3D = capturePresentationCamera(this.viewer);
      camera.switchToPerspectiveFrustum();
    } catch (error) {
      this.leave();
      throw error;
    }
  }

  private cancelTrackingRestore() {
    this.removeTrackingRestore?.();
    this.removeTrackingRestore = undefined;
  }

  private resumeTracking(entity: Entity, original: PresentationCamera): void {
    const { viewer } = this;
    const collection = entity.entityCollection;
    // A removed source can retain all its entities. Check both object identity
    // and source membership instead of reattaching a removed or same-ID substitute.
    let present = viewer.entities === collection;
    for (let i = 0; !present && i < viewer.dataSources.length; i++) {
      present = viewer.dataSources.get(i).entities === collection;
    }
    if (!present || !collection?.contains(entity)) {
      viewer.camera.lookAtTransform(Matrix4.IDENTITY);
      return;
    }
    viewer.trackedEntity = entity;
    if (Matrix4.equals(original.transform, Matrix4.IDENTITY)) return;
    // Cesium initializes a fresh tracker in its next postRender. Retain the user's
    // local offset in the *current* tracked frame, even if the entity has moved.
    this.removeTrackingRestore = viewer.scene.postRender.addEventListener(() => {
      this.cancelTrackingRestore();
      if (viewer.trackedEntity !== entity || viewer.scene.mode !== original.mode) return;
      restorePresentationCamera(viewer, { ...original, transform: viewer.camera.transform.clone() });
    });
  }

  private changeMode(mode: SceneMode): void {
    const { scene } = this.viewer;
    if (scene.mode === mode) return;
    this.changingMode = true;
    try {
      if (mode === SceneMode.SCENE2D) scene.morphTo2D(0);
      else if (mode === SceneMode.COLUMBUS_VIEW) scene.morphToColumbusView(0);
      else scene.morphTo3D(0);
    } finally { this.changingMode = false; }
  }

  leave(): void {
    const original = this.original;
    if (!original) return;
    const tracked = this.tracked;
    this.tracked = undefined;
    this.original = undefined;
    this.beforeProjection3D = undefined;
    try {
      if (!this.viewer.isDestroyed()) {
        this.viewer.camera.cancelFlight();
        this.changeMode(original.mode);
        restorePresentationCamera(this.viewer, original);
      }
    } finally { this.persistence.end(); }
    if (tracked && !this.viewer.isDestroyed() && !this.viewer.trackedEntity) this.resumeTracking(tracked, original);
  }

  /** Cesium fires morphStart before it changes coordinate systems. Allow the requested
   * transition to continue from the underlying scene, without starting another morph. */
  onExternalMorphStart(): void {
    if (this.changingMode) return;
    this.cancelTrackingRestore();
    if (!this.original) return;
    const before = this.beforeProjection3D;
    this.original = undefined;
    this.beforeProjection3D = undefined;
    // Cesium's own morphStart handler clears tracking on a user-initiated mode change.
    this.tracked = undefined;
    try { if (before) restorePresentationCamera(this.viewer, before); }
    finally { this.persistence.end(); }
  }
}
