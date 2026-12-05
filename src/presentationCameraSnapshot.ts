import { Cartesian3, Matrix4, type Camera, type SceneMode, type Viewer } from 'cesium';

export type PresentationCamera = {
  mode: SceneMode; position: Cartesian3; direction: Cartesian3; up: Cartesian3; right: Cartesian3;
  transform: Matrix4; frustum: Camera['frustum'];
};

export function capturePresentationCamera({ camera, scene }: Viewer): PresentationCamera {
  return { mode: scene.mode, position: Cartesian3.clone(camera.position), direction: Cartesian3.clone(camera.direction),
    up: Cartesian3.clone(camera.up), right: Cartesian3.clone(camera.right), transform: Matrix4.clone(camera.transform), frustum: camera.frustum.clone() };
}

/** 2D and Columbus world coordinates are projected. Restore their original local frame and map extent. */
export function restorePresentationCamera({ camera, scene }: Viewer, saved: PresentationCamera): boolean {
  if (scene.mode !== saved.mode) return false;
  camera.lookAtTransform(saved.transform);
  Cartesian3.clone(saved.position, camera.position); Cartesian3.clone(saved.direction, camera.direction);
  Cartesian3.clone(saved.up, camera.up); Cartesian3.clone(saved.right, camera.right);
  camera.frustum = saved.frustum.clone();
  scene.requestRender();
  return true;
}
