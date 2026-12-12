import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { sendFileStream } from './httpFile.ts';

test('file responses survive a missing file, mid-read failure and a client disconnect', async t => {
  let connectionClosed!: () => void;
  const disconnected = new Promise<void>(resolve => { connectionClosed = resolve; });
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'image/png');
    response.setHeader('Cache-Control', 'public, immutable');
    if (request.url === '/missing') {
      response.setHeader('Content-Length', '54321');
      return void sendFileStream(response, 'nonexistent-' + crypto.randomUUID());
    }
    if (request.url === '/broken') {
      const broken = Readable.from((async function* () {
        yield Buffer.alloc(16);
        await new Promise(resolve => setTimeout(resolve, 20));
        throw new Error('synthetic read error');
      })());
      return void sendFileStream(response, broken);
    }
    if (request.url === '/disconnect') {
      const slow = new Readable({ read() {} });
      slow.push(Buffer.alloc(32));
      slow.once('close', connectionClosed);
      return void sendFileStream(response, slow);
    }
    void sendFileStream(response, Readable.from([Buffer.from('ok')]));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port;
  const missing = await fetch(url + '/missing');
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('cache-control')!, /no-store/);
  assert.ok((await missing.json()).error);
  await assert.rejects(async () => (await fetch(url + '/broken')).arrayBuffer());
  const controller = new AbortController();
  const reader = (await fetch(url + '/disconnect', { signal: controller.signal })).body!.getReader();
  await reader.read();
  controller.abort();
  await disconnected;
  assert.equal(await (await fetch(url)).text(), 'ok');
});
