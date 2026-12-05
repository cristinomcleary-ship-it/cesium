import { open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { HttpBoundaryError } from './httpBoundary.ts';

export interface LiveCameraSource {
  id: string;
  name: string;
  url: string;
}
export interface LiveCameraSources {
  ffmpeg: string;
  cameras: LiveCameraSource[];
}

const configurationError = () => new HttpBoundaryError(503, '本机监控源配置不可用，请检查监控清单和取流配置');

async function readSmallText(path: string): Promise<string> {
  const file = await open(path, 'r');
  try {
    const result = await file.stat();
    if (!result.isFile() || result.size > 64 * 1024) throw configurationError();
    const data = Buffer.alloc(result.size + 1);
    let size = 0;
    while (size < data.length) {
      const read = await file.read(data, size, data.length - size, null);
      if (!read.bytesRead) break;
      size += read.bytesRead;
    }
    if (size !== result.size) throw configurationError();
    return data.subarray(0, size).toString('utf8').replace(/^\uFEFF/, '');
  } finally { await file.close(); }
}

// Only the two simple URL scalars in the existing stereo rig format are needed.
// Resolve them at use time so a rotated camera password stays in the source project.
function stereoUrl(yaml: string, key: string) {
  if (key !== 'left_url' && key !== 'right_url') throw configurationError();
  const lines = yaml.split(/\r?\n/);
  const cameraStart = lines.findIndex(line => /^camera:\s*(?:#.*)?$/.test(line));
  if (cameraStart < 0) throw configurationError();
  const values: string[] = [];
  for (const line of lines.slice(cameraStart + 1)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) break;
    const found = /^\s+(left_url|right_url):\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))\s*(?:#.*)?$/.exec(line);
    if (found?.[1] === key) values.push(found[2] ?? found[3] ?? found[4]);
  }
  if (values.length !== 1) throw configurationError();
  return values[0];
}

export async function loadLiveCameraSources(path: string): Promise<LiveCameraSources> {
  let raw: string;
  try { raw = await readSmallText(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ffmpeg: 'ffmpeg', cameras: [] };
    throw configurationError();
  }
  try {
    const config = JSON.parse(raw);
    if (!Array.isArray(config.cameras) || config.cameras.length > 64) throw configurationError();
    if (config.ffmpeg !== undefined && (typeof config.ffmpeg !== 'string' || !config.ffmpeg.trim())) throw configurationError();
    const sources = new Map<string, string>();
    const ids = new Set<string>();
    const cameras: LiveCameraSource[] = [];
    for (const camera of config.cameras) {
      const { id, name } = camera;
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id) ||
          typeof name !== 'string' || !name.trim() || name.length > 80) throw configurationError();
      ids.add(id);
      let url = camera.url;
      if (camera.stereoKey !== undefined) {
        if (url !== undefined || typeof camera.stereoFile !== 'string' || !camera.stereoFile.trim()) throw configurationError();
        const source = resolve(dirname(path), camera.stereoFile);
        if (!sources.has(source)) sources.set(source, await readSmallText(source));
        url = stereoUrl(sources.get(source)!, camera.stereoKey);
      }
      if (typeof url !== 'string' || url.length > 4096 || /[\s\u0000-\u001f\u007f]/u.test(url)) throw configurationError();
      const parsed = new URL(url);
      if (parsed.protocol !== 'rtsp:' || !parsed.hostname) throw configurationError();
      cameras.push({ id, name: name.trim(), url });
    }
    return { ffmpeg: config.ffmpeg ? resolve(dirname(path), config.ffmpeg) : 'ffmpeg', cameras };
  } catch { throw configurationError(); }
}
