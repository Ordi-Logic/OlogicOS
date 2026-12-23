// Module wordpress : chargé par le loader réel, face à une fausse API WordPress (connecteur REST substitué) et une base en mémoire.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { mapError, normalizeBaseUrl } from '../backend/client.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const USER = 'editor';
const APP_PW = 'abcd efgh ijkl mnop QRST uvwx';
const BASE = 'https://blog.example.com/';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

function fakeDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => d[k] === v);
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      find: (f = {}, o = {}) => { let r = rows.filter((d) => match(d, f)); if (o.limit) r = r.slice(0, o.limit); return { toArray: async () => r.map((x) => structuredClone(x)) }; },
      findOne: async (f) => { const r = rows.find((d) => match(d, f)); return r ? structuredClone(r) : null; },
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      deleteMany: async () => ({}), updateMany: async () => ({}),
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return { matchedCount: 0 }; d = { ...f }; rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1 };
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }), cols };
}

const freshWorld = () => ({
  calls: [], forceStatus: null, html: false,
  posts: [{ id: 1, title: { rendered: 'Bonjour' }, status: 'publish', date_gmt: '2026-01-01T00:00:00', link: 'https://blog.example.com/p/1', excerpt: { rendered: '<p>x</p>' }, categories: [], tags: [] }],
  comments: [{ id: 9, post: 1, author_name: 'Zoé', date_gmt: '2026-01-02T00:00:00', status: 'hold', content: { rendered: '<p>Super</p>' } }],
  plugins: [{ plugin: 'akismet/akismet', name: 'Akismet', version: '5.3', status: 'active', author: 'Automattic', description: { rendered: 'Spam' } }, { plugin: 'hello-dolly/hello', name: 'Hello Dolly', version: '1.7', status: 'inactive', author: 'Matt', description: { rendered: 'x' } }],
});

function fakeRest(world) {
  const hdr = (n) => ({ 'x-wp-total': String(n), 'x-wp-totalpages': '1' });
  const res = (body, headers = {}) => ({ status: 200, ok: true, body, headers, ms: 12 });
  const fail = (status, code) => ({ status, ok: false, body: { code, message: 'REMOTE TEXT MUST NOT LEAK' }, headers: {} });
  return {
    async request(opts) {
      assert.equal(opts.baseUrl, BASE);
      assert.equal(opts.auth?.type, 'basic');
      world.calls.push({ method: opts.method, path: opts.path, query: opts.query, json: opts.json });
      if (opts.auth.username !== USER || opts.auth.password !== APP_PW) return fail(401, 'incorrect_password');
      if (world.forceStatus) return fail(world.forceStatus, 'rest_forbidden');
      if (world.html) return { status: 200, ok: true, body: '<html>not json</html>', headers: {} };
      const p = opts.path.replace('wp-json/wp/v2/', ''); const m = opts.method; const q = opts.query ?? {};
      if (p === 'users/me') return res({ name: 'Ed', roles: ['editor'], capabilities: { publish_posts: true } });
      if (p === 'settings') return res({ title: 'Mon blog', description: 'Un site', url: BASE, language: 'fr_FR' });
      if (p === 'posts' && m === 'GET') {
        const rows = world.posts.filter((x) => !q.status || q.status === 'any' || x.status === q.status);
        return res(rows.slice(0, Number(q.per_page) || 10), hdr(rows.length));
      }
      if (p === 'posts' && m === 'POST') { const d = { id: 50, status: opts.json.status, title: { rendered: opts.json.title ?? '' }, link: '', excerpt: { rendered: '' } }; world.posts.push(d); return res(d); }
      if (/^posts\/\d+$/.test(p) && m === 'PUT') return res({ id: Number(p.split('/')[1]), status: opts.json.status ?? 'publish', title: { rendered: opts.json.title ?? 'T' } });
      if (/^posts\/\d+$/.test(p) && m === 'DELETE') return res({ id: Number(p.split('/')[1]), status: 'trash', title: { rendered: 'T' } });
      if (p === 'pages') return res([], hdr(4));
      if (p === 'comments' && m === 'GET') { const rows = world.comments.filter((x) => x.status === (q.status ?? 'approve')); return res(rows, hdr(rows.length)); }
      if (/^comments\/\d+$/.test(p) && m === 'PUT') { const c = world.comments.find((x) => x.id === Number(p.split('/')[1])); if (!c) return fail(404, 'rest_comment_invalid_id'); c.status = opts.json.status; return res(c); }
      if (p === 'plugins' && m === 'GET') return res(world.plugins);
      if (p.startsWith('plugins/') && m === 'PUT') { const pl = world.plugins.find((x) => x.plugin === p.slice(8)); if (!pl) return fail(404, 'rest_plugin_not_found'); pl.status = opts.json.status; return res(pl); }
      if (p === 'media') return res([{ id: 3, title: { rendered: 'img' }, mime_type: 'image/png', source_url: 'https://blog.example.com/a.png' }], hdr(1));
      return fail(404, 'rest_no_route');
    },
  };
}

async function setup(world = freshWorld()) {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const db = fakeDb();
  const app = await buildServer({ withDb: false, repos, config, db, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { rest: fakeRest(world) } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const events = [];
  app.modules.bus.onAny((e) => { if (e.moduleId === 'wordpress') events.push(e); });
  const mk = async (name, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'wordpress', name, config: { instanceName: name, baseUrl: BASE, username: USER, appPassword: APP_PW, timeoutMs: 5000, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async () => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/wordpress/instances/${inst.id}${path}`, headers, payload });
  return { app, db, admin, viewer, mk, client, call, events, world };
}
const out = (r) => JSON.parse(r.content[0].text);

test('manifeste : chargé sans erreur', async () => {
  const { app } = await setup();
  const entry = app.modules.registry.get('wordpress');
  assert.equal(entry.status, 'loaded', String(entry.error));
});

test('erreurs bornées et validation d\'URL', () => {
  assert.equal(mapError(401, null), 'AUTH'); assert.equal(mapError(403, { code: 'rest_forbidden' }), 'FORBIDDEN'); assert.equal(mapError(403, { code: 'incorrect_password' }), 'AUTH');
  assert.equal(mapError(404, { code: 'rest_no_route' }), 'REST_DISABLED'); assert.equal(mapError(404, { code: 'rest_post_invalid_id' }), 'NOT_FOUND'); assert.equal(mapError(503, null), 'http_503');
  assert.equal(normalizeBaseUrl('https://a.example.com/blog//'), 'https://a.example.com/blog/'); assert.equal(normalizeBaseUrl('http://192.168.1.5'), 'http://192.168.1.5/');
  for (const bad of ['ftp://x.com', 'https://u:p@x.com', 'javascript:alert(1)', '', 'pas une url']) assert.throws(() => normalizeBaseUrl(bad), { code: 'invalid_url' }, bad);
});

test('test de connexion, vue d\'ensemble et secret jamais renvoyé', async () => {
  const { mk, call, world, app, admin } = await setup();
  const inst = await mk('Blog');
  const t = (await call(inst, 'POST', '/test')).json();
  assert.equal(t.ok, true); assert.deepEqual(t.roles, ['editor']);
  const o = (await call(inst, 'GET', '/overview')).json();
  assert.equal(o.site.title, 'Mon blog'); assert.equal(o.counts.posts, 1); assert.equal(o.counts.pendingComments, 1); assert.equal(o.counts.activePlugins, 1); assert.equal(o.counts.pages, 4);
  assert.ok(world.calls.filter((c) => c.path.endsWith('posts')).every((c) => c.query.per_page === 1), 'compteurs via X-WP-Total, sans tout télécharger');
  const get = await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin });
  assert.ok(!get.body.includes(APP_PW), 'mot de passe d\'application masqué');
});

test('authentification refusée : erreur normalisée, aucun texte distant ni secret', async () => {
  const { mk, call } = await setup();
  const inst = await mk('Mauvais', { appPassword: 'wrong password value' });
  const r = await call(inst, 'GET', '/posts');
  assert.equal(r.statusCode, 502); assert.ok(!r.body.includes('REMOTE TEXT') && !r.body.includes('wrong password'));
  assert.equal((await call(inst, 'POST', '/test')).json().error, 'AUTH');
});

test('JSON invalide et API REST absente', async () => {
  const w = freshWorld(); const { mk, call } = await setup(w);
  const inst = await mk('Blog');
  w.html = true; assert.equal((await call(inst, 'GET', '/posts')).json().message, 'BAD_JSON');
  w.html = false; w.forceStatus = 403; assert.equal((await call(inst, 'GET', '/posts')).statusCode, 403);
});

test('articles : liste filtrée, brouillon, mise à jour, corbeille / suppression', async () => {
  const { mk, call, world } = await setup();
  const inst = await mk('Blog');
  const l = (await call(inst, 'GET', '/posts?status=publish&search=bon&per_page=5')).json();
  assert.equal(l.items[0].title, 'Bonjour'); assert.equal(l.total, 1);
  const c = await call(inst, 'POST', '/posts', undefined, { title: 'Nouveau', content: 'x' });
  assert.equal(c.statusCode, 200); assert.equal(c.json().status, 'draft'); // défaut brouillon
  assert.equal((await call(inst, 'PUT', '/posts/1', undefined, { title: 'Modifié' })).json().title, 'Modifié');
  await call(inst, 'DELETE', '/posts/1'); assert.equal(world.calls.at(-1).query, undefined);
  await call(inst, 'DELETE', '/posts/1?force=true'); assert.equal(world.calls.at(-1).query.force, 'true');
  assert.equal((await call(inst, 'GET', '/posts?status=nope')).statusCode, 400);
  assert.equal((await call(inst, 'PUT', '/posts/abc', undefined, { title: 'x' })).statusCode, 400);
});

test('commentaires et extensions', async () => {
  const { mk, call } = await setup();
  const inst = await mk('Blog');
  assert.equal((await call(inst, 'GET', '/comments?status=hold')).json().items.length, 1);
  assert.equal((await call(inst, 'PUT', '/comments/9', undefined, { status: 'approve' })).json().status, 'approve');
  assert.equal((await call(inst, 'PUT', '/comments/9', undefined, { status: 'bogus' })).statusCode, 400);
  const pl = (await call(inst, 'GET', '/plugins')).json();
  assert.equal(pl.total, 2); assert.equal(pl.active, 1);
  const on = await call(inst, 'PUT', '/plugins/hello-dolly/hello', undefined, { status: 'active' });
  assert.equal(on.json().status, 'active');
  assert.equal((await call(inst, 'PUT', '/plugins/..%2Fetc/passwd', undefined, { status: 'active' })).statusCode, 400);
  assert.equal((await call(inst, 'GET', '/pages')).statusCode, 200); assert.equal((await call(inst, 'GET', '/media')).json().items[0].mime, 'image/png');
});

test('RBAC : viewer en lecture seule, instance étrangère 404, authentification obligatoire', async () => {
  const { mk, call, viewer, app } = await setup();
  const inst = await mk('Blog');
  assert.equal((await call(inst, 'GET', '/posts', viewer)).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/posts', viewer, { title: 'x' })).statusCode, 403);
  assert.equal((await call(inst, 'PUT', '/plugins/akismet/akismet', viewer, { status: 'inactive' })).statusCode, 403);
  assert.equal((await call({ id: 'inconnue' }, 'GET', '/posts')).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: `/api/modules/wordpress/instances/${inst.id}/posts` })).statusCode, 401);
});

test('test-connection : mot de passe stocké non réutilisé si l\'URL change', async () => {
  const { mk, app, admin } = await setup();
  const inst = await mk('Blog');
  const post = (payload) => app.inject({ method: 'POST', url: '/api/modules/wordpress/test-connection', headers: admin, payload }).then((r) => r.json());
  assert.equal((await post({ instanceId: inst.id })).ok, true);
  assert.equal((await post({ instanceId: inst.id, baseUrl: 'https://autre.example.org' })).error, 'AUTH');
});

test('MCP : outils qualifiés, brouillon forcé, modération, aucune fuite', async () => {
  const { mk, client, world, events } = await setup();
  const inst = await mk('Blog');
  const c = await client();
  const tools = (await c.listTools()).tools.filter((x) => x.name.startsWith('wordpress_'));
  assert.deepEqual(tools.map((x) => x.name).sort(), ['wordpress_create_draft', 'wordpress_list_comments', 'wordpress_list_plugins', 'wordpress_list_posts', 'wordpress_moderate_comment']);
  // `status` n'existe pas dans le schéma : la publication par l'IA est refusée avant tout appel WordPress.
  const refused = await c.callTool({ name: 'wordpress_create_draft', arguments: { instanceId: inst.id, title: 'IA', status: 'publish' } });
  assert.equal(refused.isError, true);
  assert.equal(world.calls.filter((x) => x.method === 'POST').length, 0);
  const d2 = out(await c.callTool({ name: 'wordpress_create_draft', arguments: { instanceId: inst.id, title: 'IA2' } }));
  assert.equal(d2.post.status, 'draft');
  assert.equal(world.calls.find((x) => x.method === 'POST').json.status, 'draft');
  const m = out(await c.callTool({ name: 'wordpress_moderate_comment', arguments: { instanceId: inst.id, commentId: 9, status: 'spam' } }));
  assert.equal(m.comment.status, 'spam');
  assert.equal(out(await c.callTool({ name: 'wordpress_list_plugins', arguments: { instanceId: inst.id } })).total, 2);
  assert.ok(events.some((e) => e.type === 'wordpress.action'));
  assert.ok(!JSON.stringify(events).includes(APP_PW));
});

test('collecte : instantané, alerte hors ligne puis rétablissement', async () => {
  const w = freshWorld(); const { mk, call, events } = await setup(w);
  const inst = await mk('Blog');
  const ok = (await call(inst, 'POST', '/refresh')).json();
  assert.equal(ok.status, 'ok'); assert.equal(ok.snapshot.counts.posts, 1);
  w.forceStatus = 500;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  w.forceStatus = null;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const types = events.map((e) => e.type);
  assert.ok(types.includes('wordpress.down') && types.includes('wordpress.recovered'), types.join());
  assert.ok(!JSON.stringify(events).includes(APP_PW));
});
