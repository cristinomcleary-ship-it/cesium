import { open } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** The caller selects the authorized file and response headers. Takes ownership of the stream. */
export async function sendFileStream(response: ServerResponse, source: string | Readable): Promise<void> {
  try {
    if (typeof source === 'string') {
      if (response.destroyed || response.writableEnded) return;
      // Open before attaching the HTTP response to pipeline. A missing file
      // can still return an ordinary status instead of a reset connection.
      const file = await open(source, 'r');
      try { source = file.createReadStream(); }
      catch (error) { await file.close(); throw error; }
    }
    if (response.destroyed || response.writableEnded) {
      source.on('error', () => {}); // Closing an already disconnected request.
      source.destroy();
      return;
    }
    await pipeline(source, response);
  } catch (error) {
    if (response.destroyed || response.writableEnded) return;
    if (response.headersSent) { response.destroy(); return; }
    response.statusCode = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500;
    for (const header of ['Content-Disposition', 'Content-Length', 'Content-Range', 'Content-Encoding']) response.removeHeader(header);
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'private, no-store');
    response.end(JSON.stringify({ error: '文件暂时无法读取，请稍后重试' }));
  }
}
