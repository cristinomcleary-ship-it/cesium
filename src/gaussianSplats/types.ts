import type { PhotogrammetryTransform } from '../photogrammetryTransform';

export type GaussianSplatSourceKind = 'upload' | 'local-tileset' | 'remote-tileset';

export type GaussianSplatPlacementMode = 'mapPick' | 'customGeo' | 'native';

export type GaussianSplatUpAxis = 'source' | 'z-up' | 'y-up' | 'y-down';

export type GaussianSplatTransform = {
  /** Anchor longitude in degrees when georeferenced by user placement. */
  longitude: number;
  /** Anchor latitude in degrees when georeferenced by user placement. */
  latitude: number;
  /** Anchor ellipsoidal height in meters. */
  height: number;
  /** Local East offset in meters. */
  east: number;
  /** Local North offset in meters. */
  north: number;
  /** Local Up offset in meters. */
  up: number;
  /** Heading rotation in degrees (counter-clockwise around Up). */
  heading: number;
  /** Pitch rotation in degrees. */
  pitch: number;
  /** Roll rotation in degrees. */
  roll: number;
  /** Uniform scale multiplier (> 0). */
  scale: number;
};

export type GaussianSplatStats = {
  totalPoints: number;
  tileCount: number;
  sourceShDegree: number;
  outputShDegree: number;
  maxPointsPerTile: number;
  estimatedMaxTileWasmMB: number;
  sourceFormat: 'glb' | 'spz' | 'ply' | 'splat' | 'tileset';
  sourceBytes: number;
  /** Local bounding box [minX, minY, minZ, maxX, maxY, maxZ] in Z-up tile space. */
  localBounds?: [number, number, number, number, number, number];
  /** Robust core bounding box [p1X, p1Y, p1Z, p99X, p99Y, p99Z] excluding outlier floater splats. */
  coreBounds?: [number, number, number, number, number, number];
  /** Robust bottom-center anchor [medianX, medianY, p2Z] in Z-up tile space. */
  anchorOrigin?: [number, number, number];
  /** True when the tileset already carries ECEF coordinates (georeferenced). */
  georeferenced: boolean;
  /** Explicit native placement without inferred georeferencing. */
  preserveNative?: boolean;
  /** Original source coordinates subtracted before 24-bit encoding. */
  sourceOrigin?: [number, number, number];
  positionStep?: number;
};

export type GaussianSplatRecord = {
  version: 1;
  id: string;
  name: string;
  sourceKind: GaussianSplatSourceKind;
  tilesetUrl: string;
  /** Original local directory path when mounted from disk. */
  localPath?: string;
  /** Remote URL when loaded from an HTTP/HTTPS tileset. */
  remoteUrl?: string;
  visible: boolean;
  placementMode: GaussianSplatPlacementMode;
  upAxis: GaussianSplatUpAxis;
  maximumScreenSpaceError: number;
  transform: GaussianSplatTransform;
  /** Authoritative 16-element Cesium3DTileset.modelMatrix saved by PhotogrammetryEditor. */
  matrix?: number[];
  /** Baseline/pivot/offset metadata matching PhotogrammetryEditor's exact workflow. */
  photogrammetryEditor?: PhotogrammetryTransform;
  stats: GaussianSplatStats;
  createdAt: string;
  updatedAt: string;
};

export type GaussianSplatListResponse = {
  version: 1;
  records: GaussianSplatRecord[];
};

export const GAUSSIAN_SPLAT_LIMITS = {
  maxUploadBytes: 2 * 1024 * 1024 * 1024, // 2 GB single file upload ceiling
  maxRecordCount: 200,
  maxNameLength: 240,
  defaultTargetPointsPerTile: 350_000,
  /** Keep every tile well below Cesium's 1.6 GB SPZ WASM pre-flight ceiling. */
  maxTileWasmBytes: 256 * 1024 * 1024,
  defaultSse: 8,
} as const;

export function defaultGaussianSplatTransform(): GaussianSplatTransform {
  return {
    longitude: 120.9,
    latitude: 30.8,
    height: 0,
    east: 0,
    north: 0,
    up: 0,
    heading: 0,
    pitch: 0,
    roll: 0,
    scale: 1,
  };
}
