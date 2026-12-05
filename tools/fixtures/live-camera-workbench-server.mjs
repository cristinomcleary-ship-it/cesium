// Run from the repository root to exercise the workbench with locally configured cameras.
// All business stores point to a new test directory. The source manifest is read-only.
import { createServer } from 'vite';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const output = resolve('output/live-camera-workbench');
await mkdir(output, { recursive: true });
const data = await mkdtemp(join(output, 'project-'));
process.env.CESIUM_LIVE_CAMERA_CONFIG ??= resolve('output/current-version/workspace/project-data/live-cameras/sources.local.json');
for (const key of ['CESIUM_DATA_DIR','CESIUM_MANAGEMENT_DATA_DIR','CESIUM_SAFETY_DATA_DIR']) process.env[key] = data;
const server = await createServer({
  cacheDir: 'node_modules/.vite-live-cameras',
  plugins: [{ name: 'isolated-live-camera-test', configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      if (req.url === '/__isolated-camera-test') { res.end('isolated-live-camera-test'); return; }
      if (!req.url?.startsWith('/node_modules/.vite/deps/')) return next();
      res.writeHead(307, { Location: req.url.replace('/.vite/deps/', '/.vite-live-cameras/deps/') });
      res.end();
    });
  } }],
  optimizeDeps: { entries: ['index.html', 'ar-v2.html'] },
  server: { host: '127.0.0.1', port: 5328, strictPort: true, hmr: false, watch: null },
});
await server.listen();
await server.watcher.close();
console.log('Isolated camera test server is ready on port 5328.');
process.stdin.resume();
process.stdin.on('data', async chunk => {
  if (chunk.toString().trim() === 'stop') { await server.close(); process.exit(0); }
});
