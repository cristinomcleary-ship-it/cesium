import { parentPort, workerData } from 'node:worker_threads';
import { open } from 'node:fs/promises';
import { freemem } from 'node:os';
import { parseGaussianSource, tileGaussianSplat } from './gaussianSplatTiler.ts';

async function readSource() {
  const handle = await open(workerData.source, 'r');
  try {
    const { size } = await handle.stat();
    if (size !== workerData.bytes || size > workerData.limit) throw new Error('源文件已改变，请重新导入');
    if (size + 256 * 1024 ** 2 > freemem()) throw new Error('读取高斯模型内存不足，请分区导入');
    const bytes = Buffer.allocUnsafe(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw new Error('读取高斯文件时内容被截断');
      offset += bytesRead;
    }
    return parseGaussianSource(bytes, workerData.extension);
  } finally {
    await handle.close();
  }
}

try {
  const result = await tileGaussianSplat(await readSource(), workerData.options);
  parentPort.postMessage({ stats: result.stats });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : '切片失败' });
}
