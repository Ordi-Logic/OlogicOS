// Opérations WordPress partagées par les routes HTTP et les outils MCP. `api` = client de client.js.
import { WpError, POST_STATUS, COMMENT_STATUS, PLUGIN_RE } from './client.js';

const MUTABLE_POST = ['draft', 'pending', 'publish', 'private', 'future'];
const text = (v, max) => String(v ?? '').slice(0, max);
const rendered = (v) => (typeof v === 'object' && v ? v.rendered ?? v.raw ?? '' : v ?? '');
const strip = (html, max) => text(String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), max);
const ids = (v, field) => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 50 || !v.every((n) => Number.isInteger(n) && n > 0)) throw new WpError(`invalid_${field}`);
  return v;
};
const int = (v, min, max, def) => { const n = Number(v); return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : def; };
export const isId = (v) => /^[1-9]\d{0,9}$/.test(String(v));

export const shapePost = (p) => ({
  id: p.id, title: strip(rendered(p.title), 300), status: text(p.status, 20), date: p.date_gmt ?? p.date ?? null, modified: p.modified_gmt ?? p.modified ?? null,
  link: text(p.link, 500), excerpt: strip(rendered(p.excerpt), 300), author: p.author ?? null, categories: p.categories ?? [], tags: p.tags ?? [], type: p.type ?? 'post',
});
export const shapeComment = (c) => ({
  id: c.id, post: c.post, author: text(c.author_name, 100), date: c.date_gmt ?? c.date ?? null, status: text(c.status, 20), excerpt: strip(rendered(c.content), 400), link: text(c.link, 500),
});
export const shapePlugin = (p) => ({
  plugin: text(p.plugin, 200), name: strip(p.name, 150), version: text(p.version, 40), status: p.status === 'active' ? 'active' : 'inactive', author: strip(p.author, 100), description: strip(rendered(p.description), 300),
});
export const shapeMedia = (m) => ({
  id: m.id, title: strip(rendered(m.title), 200), mime: text(m.mime_type, 80), date: m.date_gmt ?? m.date ?? null, url: text(m.source_url, 500), bytes: m.media_details?.filesize ?? null,
});

const page = (r, items) => ({ items, total: r.total ?? items.length, totalPages: r.totalPages ?? 1 });
const arr = (r) => { if (!Array.isArray(r.data)) throw new WpError('BAD_JSON'); return r.data; };

export async function listPosts(api, { status = 'any', search, page: pg = 1, perPage = 20 } = {}, type = 'posts') {
  if (!POST_STATUS.includes(status)) throw new WpError('invalid_status');
  const query = { status, page: int(pg, 1, 1000, 1), per_page: int(perPage, 1, 100, 20), orderby: 'date', order: 'desc', context: 'edit' };
  if (search) query.search = text(search, 200);
  const r = await api.call('GET', type, { query });
  return page(r, arr(r).map(shapePost));
}
export const listPages = (api, q) => listPosts(api, q, 'pages');

function postBody(i, { create }) {
  const b = {};
  if (i.title !== undefined) b.title = text(i.title, 500);
  if (i.content !== undefined) b.content = text(i.content, 500_000);
  if (i.excerpt !== undefined) b.excerpt = text(i.excerpt, 5000);
  if (i.status !== undefined) { if (!MUTABLE_POST.includes(i.status)) throw new WpError('invalid_status'); b.status = i.status; }
  const c = ids(i.categories, 'categories'); if (c) b.categories = c;
  const t = ids(i.tags, 'tags'); if (t) b.tags = t;
  if (create) { b.status ??= 'draft'; if (!b.title && !b.content) throw new WpError('invalid_input'); }
  else if (!Object.keys(b).length) throw new WpError('invalid_input');
  return b;
}
export async function createPost(api, input) { return shapePost((await api.call('POST', 'posts', { json: postBody(input, { create: true }) })).data); }
export async function updatePost(api, postId, input) {
  if (!isId(postId)) throw new WpError('invalid_id');
  return shapePost((await api.call('PUT', `posts/${postId}`, { json: postBody(input, { create: false }) })).data);
}
/** Corbeille par défaut ; `force` supprime définitivement. */
export async function deletePost(api, postId, force = false) {
  if (!isId(postId)) throw new WpError('invalid_id');
  const r = await api.call('DELETE', `posts/${postId}`, { query: force ? { force: 'true' } : undefined });
  return { id: Number(postId), deleted: force === true, trashed: force !== true, post: r.data?.previous ? shapePost(r.data.previous) : r.data?.id ? shapePost(r.data) : null };
}

export async function listComments(api, { status = 'hold', page: pg = 1, perPage = 20 } = {}) {
  if (!COMMENT_STATUS.includes(status)) throw new WpError('invalid_status');
  const r = await api.call('GET', 'comments', { query: { status, page: int(pg, 1, 1000, 1), per_page: int(perPage, 1, 100, 20), context: 'edit' } });
  return page(r, arr(r).map(shapeComment));
}
export async function moderateComment(api, commentId, status) {
  if (!isId(commentId)) throw new WpError('invalid_id');
  if (!COMMENT_STATUS.includes(status)) throw new WpError('invalid_status');
  return shapeComment((await api.call('PUT', `comments/${commentId}`, { json: { status } })).data);
}

export async function listPlugins(api) {
  const r = await api.call('GET', 'plugins');
  const items = arr(r).map(shapePlugin);
  return { items, total: items.length, active: items.filter((p) => p.status === 'active').length };
}
export async function setPlugin(api, plugin, status) {
  if (!PLUGIN_RE.test(plugin ?? '') || plugin.length > 200) throw new WpError('invalid_plugin');
  if (status !== 'active' && status !== 'inactive') throw new WpError('invalid_status');
  return shapePlugin((await api.call('PUT', `plugins/${plugin}`, { json: { status } })).data);
}

export async function listMedia(api, { page: pg = 1, perPage = 20 } = {}) {
  const r = await api.call('GET', 'media', { query: { page: int(pg, 1, 1000, 1), per_page: int(perPage, 1, 100, 20), orderby: 'date', order: 'desc' } });
  return page(r, arr(r).map(shapeMedia));
}

/** Authentification, rôle et latence (GET users/me). */
export async function testConnection(api) {
  const started = Date.now();
  const r = await api.call('GET', 'users/me', { query: { context: 'edit' } });
  const roles = Array.isArray(r.data.roles) ? r.data.roles.map((x) => text(x, 40)) : [];
  return { ok: true, user: text(r.data.name, 100), roles, canPublish: r.data.capabilities?.publish_posts === true, canManage: r.data.capabilities?.activate_plugins === true, latencyMs: r.ms ?? Date.now() - started };
}

/** Vue d'ensemble : titre/description, compteurs (en-têtes X-WP-Total), latence. Les sections refusées (droits) sont signalées, pas fatales. */
export async function overview(api) {
  const started = Date.now();
  const me = await testConnection(api); // échec ici = site/identifiants KO → propagé
  const unavailable = [];
  const safe = async (section, fn) => { try { return await fn(); } catch (e) { unavailable.push({ section, code: e.code ?? 'error' }); return null; } };
  const site = await safe('settings', async () => { const d = (await api.call('GET', 'settings')).data; return { title: text(d.title, 200), description: text(d.description, 400), url: text(d.url, 300), language: text(d.language, 20), timezone: text(d.timezone_string, 60) }; });
  const [published, drafts, pages, pending, plugins] = await Promise.all([
    safe('posts', () => api.count('posts', { status: 'publish' })),
    safe('drafts', () => api.count('posts', { status: 'draft' })),
    safe('pages', () => api.count('pages', { status: 'publish' })),
    safe('comments', () => api.count('comments', { status: 'hold' })),
    safe('plugins', async () => { const p = await listPlugins(api); return { total: p.total, active: p.active }; }),
  ]);
  return {
    ts: new Date().toISOString(), me, site, unavailable,
    counts: { posts: published, drafts, pages, pendingComments: pending, plugins: plugins?.total ?? null, activePlugins: plugins?.active ?? null },
    latencyMs: me.latencyMs, totalMs: Date.now() - started,
  };
}
