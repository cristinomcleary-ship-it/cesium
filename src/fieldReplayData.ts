import type { LoadedMachineryAsset } from './machinery/types';
import type { MachineryPoseEntry } from './machineryPoseRecorder';
import { canonicalBoomToSource, canonicalHeadingToSource } from './machineryTelemetry';
import { MACHINERY_ASSET_VERSION, type MachineryAssetId, type MachineryMetadata } from './machineryTypes';
import { MACHINERY_PARAMETER_DEFAULTS, validateMachineryMetadata } from './machineryValidation';
import type { RailSafetyPosition, RailSafetyPositionSample } from './railSafetyTypes';

export type FieldReplayFrame = {
  time: number; position: RailSafetyPosition; segment: number; detail: string; assetId?: MachineryAssetId; pose?: MachineryMetadata; asset?: LoadedMachineryAsset;
};

/** Rebuild each capture from its own initial observation. Never fill a gap with today's machine. */
export function machineryReplayFrames(entries: readonly MachineryPoseEntry[], assets?: ReadonlyMap<string, LoadedMachineryAsset>) {
  const frames: FieldReplayFrame[] = [];
  let fields: Record<string, number | boolean> = Object.create(null), segment = 0, lastAsset = '';
  const positionSources = new Map<string, string>();
  const sourceLabel = { manual: '人工', measured: '实测', simulated: '模拟', mixed: '混合' };
  for (const entry of entries) {
    if (entry.kind === 'initial' || entry.assetId !== lastAsset) {
      fields = Object.create(null); positionSources.clear(); segment++; lastAsset = entry.assetId;
    }
    for (const change of entry.changes) {
      fields[change.field] = change.value;
      if (change.field === 'longitude' || change.field === 'latitude') positionSources.set(change.field, sourceLabel[change.source]);
    }
    const { longitude, latitude, height, heading, visible } = fields, time = Date.parse(entry.recordedAt);
    if (typeof longitude !== 'number' || typeof latitude !== 'number' || typeof height !== 'number'
      || !Number.isFinite(time) || Math.abs(longitude) > 180 || Math.abs(latitude) > 90) continue;
    const position = { longitude, latitude, height };
    const last = frames.at(-1);
    if (last && time < last.time) segment++;
    const frame: FieldReplayFrame = { time, segment, position, assetId: entry.assetId,
      detail: Array.from(new Set(positionSources.values())).join(' / ') + '站位 · ' + entry.changes.map(change => change.description).join('；') };
    const asset = assets?.get(entry.assetId);
    const keys = Object.keys(MACHINERY_PARAMETER_DEFAULTS[entry.assetId]);
    if (asset && typeof heading === 'number' && typeof visible === 'boolean' && keys.every(key => typeof fields[key] === 'number')) {
      const parameters: Record<string, number> = {};
      for (const key of keys) {
        const value = fields[key];
        if (typeof value === 'number') parameters[key] = key === 'boom_rotation_deg'
          ? canonicalBoomToSource(asset, value, entry.modelFrontAxisDeg) : value;
      }
      try {
        frame.pose = validateMachineryMetadata({ schemaVersion: 1, assetId: asset.id, assetVersion: MACHINERY_ASSET_VERSION,
          visible, parameters, proportional: false, placement: { ...position, heading: canonicalHeadingToSource(heading, entry.modelFrontAxisDeg) } });
        frame.asset = asset;
      } catch { /* Positions remain usable when an older observation lacks enough geometry for a pose. */ }
    }
    frames.push(frame);
  }
  // Clock corrections must not reverse playback order or join disconnected captures.
  return frames.sort((a, b) => a.time - b.time);
}

export async function loadMachineryReplay(entries: readonly MachineryPoseEntry[], mode: 'track' | 'pose',
  from: number, to: number, signal: AbortSignal, loadAsset: (id: MachineryAssetId, signal: AbortSignal) => Promise<LoadedMachineryAsset>) {
  const inRange = (frame: FieldReplayFrame) => from <= frame.time && frame.time <= to;
  const track = machineryReplayFrames(entries).filter(inRange);
  const timing = '按姿态记录时间回放，分段记录之间跳过停录时段。';
  if (!track.length || mode === 'track') return { frames: track, note: timing };
  const ids = [...new Set(track.map(frame => frame.assetId!))];
  const loads = await Promise.allSettled(ids.map(id => loadAsset(id, signal)));
  signal.throwIfAborted();
  const assets = new Map<string, LoadedMachineryAsset>(), missing = new Set<MachineryAssetId>();
  loads.forEach((load, i) => { if (load.status === 'fulfilled') assets.set(ids[i], load.value); else missing.add(ids[i]); });
  const frames = machineryReplayFrames(entries, assets).filter(inRange), playable = frames.filter(frame => frame.pose);
  const unavailable = frames.filter(frame => missing.has(frame.assetId!)).length, incomplete = frames.length - playable.length - unavailable;
  return { frames: playable, empty: '所选时段有机械记录，可在二维轨迹回放中查看站位。',
    note: [timing, unavailable ? `${unavailable} 条记录的模型资产未载入，可重新筛选以重试。` : '',
      incomplete ? `${incomplete} 条记录缺少完整有效的姿态参数。` : ''].filter(Boolean).join(' ') };
}

export function guardReplayFrames(samples: readonly RailSafetyPositionSample[], staleSeconds: number): FieldReplayFrame[] {
  let lastTime = -Infinity, segment = 0;
  return samples.map(sample => {
    const time = Date.parse(sample.timestamp);
    if (time - lastTime >= staleSeconds * 1000) segment++;
    lastTime = time;
    return { time, segment, position: sample.position,
      detail: `实测 · 设备 ${sample.deviceId} · 水平精度 ${sample.accuracyMeters} m` };
  });
}
