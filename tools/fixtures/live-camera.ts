import 'cesium/Build/Cesium/Widgets/widgets.css';
import { Cartesian3, Color, CustomDataSource, Matrix4, SceneMode, Viewer } from 'cesium';
import { captureLiveCameraPose, LiveCameraProjection, type LiveCameraStatus } from '../../src/liveCameraProjection';
import { LiveCameraNavigation } from '../../src/liveCameraNavigation';

// Only the fixture's synthetic stream is intercepted. No live source or business data is accessed.
const viewer = new Viewer('viewer', {
  globe: false, baseLayer: false, geocoder: false, animation: false, timeline: false,
  baseLayerPicker: false, fullscreenButton: false, navigationHelpButton: false, homeButton: false,
  sceneModePicker: false, skyBox: false, skyAtmosphere: false, contextOptions: { webgl: { preserveDrawingBuffer: true } },
});
if (viewer.scene.sun) viewer.scene.sun.show = false;
if (viewer.scene.moon) viewer.scene.moon.show = false;
viewer.scene.backgroundColor = Color.BLACK;
const projection = new LiveCameraProjection(viewer);
let begins = 0, ends = 0;
const navigation = new LiveCameraNavigation(viewer, { begin() { begins++; }, end() { ends++; } });
const pose = { longitude: 108, latitude: 32, height: 15, heading: 42, pitch: -12, roll: 11, fov: 65, distance: 5 };
const statuses: LiveCameraStatus[] = [];
let connections = 0, disconnects = 0;
let active: ReadableStreamDefaultController<Uint8Array> | undefined;
const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  if (!String(input).startsWith('/api/live-cameras/')) return originalFetch(input, init);
  const denied = String(input).includes('/denied/');
  if (denied) return new Response(null, { status: 403 });
  return new Response(new ReadableStream({
    start(controller) {
      active = controller;
      connections++;
      init?.signal?.addEventListener('abort', () => {
        disconnects++;
        if (active === controller) active = undefined;
        try { controller.close(); } catch { /* The synthetic source may have closed first. */ }
      }, { once: true });
    },
  }), { headers: { 'Content-Type': 'multipart/x-mixed-replace; boundary=sample' } });
};
async function push(blueCorner: boolean) {
  const target = active;
  if (!target) throw Error('No viewer connected');
  const canvas = document.createElement('canvas');
  canvas.width = 96; canvas.height = 64;
  const context = canvas.getContext('2d')!;
  const colors = [blueCorner ? 'blue' : 'red', 'lime', 'blue', 'yellow'];
  colors.forEach((color, i) => {
    context.fillStyle = color;
    context.fillRect((i % 2) * 48, Math.floor(i / 2) * 32, 48, 32);
  });
  const jpeg = (await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/jpeg', .95)));
  const header = new TextEncoder().encode(`--sample\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.size}\r\n\r\n`);
  target.enqueue(header);
  target.enqueue(new Uint8Array(await jpeg.arrayBuffer()));
  target.enqueue(new Uint8Array([13, 10]));
}
function pixels() {
  viewer.render();
  const { canvas } = viewer;
  const gl = canvas.getContext('webgl2')!;
  return [[.33, .33], [.66, .33], [.33, .66], [.66, .66]].map(([x, y]) => {
    const color = new Uint8Array(4);
    gl.readPixels(Math.floor(x * canvas.width), Math.floor((1 - y) * canvas.height), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, color);
    return [...color.slice(0, 3)];
  });
}
Object.assign(window, { liveTest: {
  open(id: string) { projection.open(id, pose, status => statuses.push(status)); },
  close() { projection.close(); },
  end() { active?.close(); },
  pan() { viewer.camera.moveRight(50); viewer.scene.requestRender(); },
  state() { return {
    primitives: viewer.scene.primitives.length, connections, disconnects, statuses: [...statuses],
    pose: captureLiveCameraPose(viewer), cameraPositionError: Cartesian3.distance(viewer.camera.positionWC,
      Cartesian3.fromDegrees(pose.longitude, pose.latitude, pose.height)),
  }; },
  pixels, push,
} });

viewer.scene.morphStart.addEventListener(() => {
  if (navigation.isChangingMode) return;
  navigation.onExternalMorphStart();
  projection.close();
});
function cameraSnapshot() {
  const { camera, scene } = viewer;
  return { mode: scene.mode, position: Cartesian3.pack(camera.position, []), up: Cartesian3.pack(camera.up, []),
    direction: Cartesian3.pack(camera.direction, []), transform: Array.from({ length: 16 }, (_, i) => camera.transform[i]),
    frustum: Array.from({ length: 16 }, (_, i) => camera.frustum.projectionMatrix[i]), begins, ends };
}
Object.assign(window, { liveNavigationTest: {
  setMode(mode: string) {
    if (mode === '2D') viewer.scene.morphTo2D(0);
    else if (mode === 'CV') viewer.scene.morphToColumbusView(0);
    else {
      viewer.scene.morphTo3D(0);
      if (mode === 'ortho') viewer.camera.switchToOrthographicFrustum();
      else viewer.camera.switchToPerspectiveFrustum();
    }
  },
  viewpoint() {
    viewer.camera.setView({ destination: Cartesian3.fromDegrees(109, 31, 3000), orientation: { heading: .2, pitch: -1.1, roll: 0 } });
    viewer.render();
  },
  snapshot: cameraSnapshot,
  start() {
    navigation.enter();
    if (viewer.scene.mode !== SceneMode.SCENE3D) throw Error('Live view did not enter 3D');
    projection.open('mode-camera', pose, status => statuses.push(status));
  },
  stop() { projection.close(); navigation.leave(); },
} });

let trackedSource: CustomDataSource;
Object.assign(window, { trackingTest: {
  async startTracking() {
    viewer.scene.morphTo3D(0);
    trackedSource = new CustomDataSource('GIS tracking fixture');
    await viewer.dataSources.add(trackedSource);
    const entity = trackedSource.entities.add({ id: 'tracked-A', position: Cartesian3.fromDegrees(110, 30, 30),
      viewFrom: new Cartesian3(50, -65, 80) });
    viewer.trackedEntity = entity;
    viewer.render(); viewer.render();
    viewer.camera.moveBackward(30);
    viewer.render();
    return cameraSnapshot();
  },
  removeTarget() { trackedSource.entities.removeById('tracked-A'); },
  removeSource() { viewer.dataSources.remove(trackedSource); },
  inspect() {
    viewer.render(); viewer.render();
    return { ...cameraSnapshot(), tracked: viewer.trackedEntity?.id ?? null,
      identityFrame: Matrix4.equals(viewer.camera.transform, Matrix4.IDENTITY) };
  },
} });
