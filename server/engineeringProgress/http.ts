import type { IncomingMessage } from 'node:http';
import type { DimensionAnnotation, HologramDisplayConfig } from '../../src/constructionProgress/types.ts';
import { ENGINEERING_PROGRESS_API } from '../../src/constructionProgress/types.ts';
import { check, key, ManagementError } from './domain.ts';
import type { ProgressAccess, createEngineeringProgressStore } from './store.ts';
type Store = ReturnType<typeof createEngineeringProgressStore>;
async function input(request: IncomingMessage) {
 check(request.headers['content-type']?.startsWith('application/json'), 'CONTENT_TYPE', '请求必须为JSON');
 const chunks: Buffer[] = []; let bytes = 0;
 for await (const chunk of request) { const value = Buffer.from(chunk); bytes += value.length; check(bytes <= 8 * 1024 * 1024, 'PROGRESS_BODY_TOO_LARGE', '新工程接口请求超过8MB预算，请使用服务端选择器', 413); chunks.push(value); }
 try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ManagementError(400, 'INVALID_JSON', 'JSON格式无效'); }
}
export async function handleEngineeringProgressRequest(store: Store, url: URL, request: IncomingMessage, access: ProgressAccess): Promise<unknown> {
 const route = url.pathname.slice(ENGINEERING_PROGRESS_API.length), query = url.searchParams;
 const scopeId = () => key(query.get('scopeId'), '工程作用域');
 if (request.method === 'GET') {
  if (route === '/scopes') return store.scopes(access, query.get('libraryRecordId') ?? undefined);
  if (route === '/state') return store.state(access, scopeId());
  if (route === '/snapshots') { const view = query.get('view') ?? 'corrected'; check(view === 'original' || view === 'corrected', 'PROGRESS_VIEW', '历史视图无效'); return store.snapshots(access, query.get('businessDate') ?? undefined, view); }
  if (route === '/history') return store.history(access, { scopeId: scopeId(), componentId: query.get('componentId') ?? undefined, businessDate: query.get('businessDate') ?? undefined, after: query.has('after') ? Number(query.get('after')) : undefined, limit: query.has('limit') ? Number(query.get('limit')) : undefined });
  if (route === '/snapshot-jobs') return store.jobs(access);
  if (route === '/audit') return store.audit(access, scopeId());
  if (route === '/hologram/resources') return store.resources(access, scopeId());
  if (route === '/hologram/config') return { config: store.document<HologramDisplayConfig>(access, scopeId(), 'config', key(query.get('resourceId')))[0] ?? null };
  if (route === '/dimensions/annotations') { const annotations = store.document<DimensionAnnotation>(access, scopeId(), 'annotation'); return { annotations: query.has('componentId') ? annotations.filter(a => a.componentId === query.get('componentId')) : annotations }; }
  const catalog = route.match(/^\/scopes\/([^/]+)\/catalog$/); if (catalog) return store.catalog(access, key(decodeURIComponent(catalog[1])));
  const snapshot = route.match(/^\/snapshots\/([^/]+)$/); if (snapshot) return store.snapshot(access, key(decodeURIComponent(snapshot[1])));
  const operation = route.match(/^\/operations\/([^/]+)$/); if (operation) return store.operation(access, key(decodeURIComponent(operation[1])));
 } else if (request.method === 'POST') {
  const value = await input(request);
  if (route === '/scopes/register') return store.register(access, value);
  if (route === '/commands') return store.set(access, value);
  if (route === '/corrections') return store.set(access, value, true);
  if (route === '/snapshot-jobs' || route === '/snapshot-jobs/retry') return store.retryJobs(access, value);
  if (route === '/hologram/resources') return store.saveDocument(access, value, 'resource');
  if (route === '/hologram/config') return store.saveDocument(access, value, 'config');
  if (route === '/dimensions/annotations') return store.saveDocument(access, value, 'annotation');
 } else throw new ManagementError(405, 'METHOD_NOT_ALLOWED', '工程状态接口仅支持GET或POST');
 throw new ManagementError(404, 'PROGRESS_ENDPOINT_NOT_FOUND', '工程状态接口不存在');
}