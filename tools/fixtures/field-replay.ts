import { Cartesian3, Color, GridImageryProvider, Viewer } from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { MachineryCaptureController } from '../../src/machineryCaptureController';
import { defaultMachineryParameters, loadMachineryAsset } from '../../src/machinery/index';
import { RailSafetyPanel } from '../../src/railSafetyPanel';

document.body.dataset.stage = 'viewer';
const viewer = new Viewer('map', { baseLayer: false, baseLayerPicker: false, timeline: false, animation: false,
  requestRenderMode: true, geocoder: false, homeButton: false, navigationHelpButton: false });
viewer.imageryLayers.addImageryProvider(new GridImageryProvider({ color: Color.fromCssColorString('#66899b') }));
viewer.camera.setView({ destination: Cartesian3.fromDegrees(120, 30, 2000) });
const actorId = 'operator', projectId = 'test-project', resourceId = 'test-crane', guardId = 'test-guard', deviceId = 'test-device';
document.body.dataset.stage = 'machinery-asset';
const asset = await loadMachineryAsset('crane');
const state = { schemaVersion: 1 as const, assetId: asset.id, assetVersion: asset.version, proportional: false, visible: true,
  parameters: defaultMachineryParameters(asset), placement: { longitude: 120, latitude: 30, height: 100, heading: 25 } };
const snapshot = { actorId, projectId, resourceId, resourceName: '试验吊机', asset, state };
const host = document.getElementById('ui')!;
document.body.dataset.stage = 'panels';
const capture = new MachineryCaptureController({ viewer, host, getSnapshot: () => snapshot,
  getTelemetry: () => ({ fields: [], modelFrontAxisDeg: 0 }), presetView: async () => false });
const captureContext = { actorId, projectId, canView: true, canEdit: false, active: true, records: [{ id: resourceId, name: snapshot.resourceName, assetId: asset.id }] };
capture.setContext(captureContext, resourceId, true, true);
const forbidden = async () => { throw new Error('Unexpected write in read-only fixture'); };
const panel = new RailSafetyPanel({ viewer, host, save: forbidden, remove: forbidden, editMachinery: () => {} });
const station = state.placement;
const polygon = [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001]].map(([x, y]) => ({ ...station, longitude: station.longitude + x, latitude: station.latitude + y }));
const guard = { id: guardId, projectId, revision: 1, name: '试验防护员', status: 'active', createdAt: '', updatedAt: '', createdBy: '',
  definition: { kind: 'guard', schemaVersion: 1, station: { longitude: 120, latitude: 30, height: 100 },
    polygon: polygon.map(({ longitude, latitude, height }) => ({ longitude, latitude, height })), resourceIds: [],
    workArea: { deviceId, staleAfterSeconds: 30, polygon: polygon.map(({ longitude, latitude, height }) => ({ longitude, latitude, height })) } } };
const panelContext = { actorId, projectId, canView: true, canEdit: false, active: true, records: [guard], tasks: [], resources: [] };
Object.assign(window, { probe: { viewer, capture, panel, state, captureContext, panelContext, deviceId, guardId,
  moveMachine(index: number) {
    state.placement.longitude = 120 + index / 1000; state.placement.heading = 25 + index * 10;
    capture.observeState(resourceId, state, asset);
  },
  showGuard() { panel.setContext(panelContext); panel.openDefinition('guard', guardId); },
  feedGuard(index: number, source: 'measured' | 'simulated' = 'measured') {
    return panel.ingestPositionSample({ source, timestamp: new Date(Date.now() - (3 - index) * 1000).toISOString(),
      projectId, deviceId, coordinateSystem: 'WGS84', accuracyMeters: 1.5,
      position: { longitude: 120 + index / 10000, latitude: 30 + index / 10000, height: 100 } });
  },
} });
document.body.dataset.stage = 'ready';
