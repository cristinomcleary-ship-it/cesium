export const maximumLiveCameraStreams = 4;

/** WGS84 longitude/latitude, ellipsoid height, Cesium heading/pitch/roll,
 * long-axis perspective field of view (degrees), and projection distance (m). */
export type LiveCameraPose = {
  longitude: number;
  latitude: number;
  height: number;
  heading: number;
  pitch: number;
  roll: number;
  fov: number;
  distance: number;
};

export const liveCameraFields = [
  { key: 'longitude', label: '经度（°）', min: -180, max: 180 },
  { key: 'latitude', label: '纬度（°）', min: -90, max: 90 },
  { key: 'height', label: '椭球高（m）', min: -12000, max: 100000000 },
  { key: 'heading', label: '朝向（°）', min: 0, max: 360 },
  { key: 'pitch', label: '俯仰（°）', min: -90, max: 90 },
  { key: 'roll', label: '横滚（°）', min: -360, max: 360 },
  { key: 'fov', label: '长边视场角（°）', min: 1, max: 179 },
  { key: 'distance', label: '投影距离（m）', min: 0.1, max: 100000 },
] as const;

export function validateLiveCameraPose(raw: unknown): LiveCameraPose {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== liveCameraFields.length) {
    throw new Error('请完整填写八项机位参数。');
  }
  const result = {} as LiveCameraPose;
  for (const { key, label, min, max } of liveCameraFields) {
    const value = (raw as Record<string, unknown>)[key];
    if (!Object.hasOwn(raw, key) || typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${label}的取值范围为 ${min} 至 ${max}。`);
    }
    result[key] = value;
  }
  return result;
}
