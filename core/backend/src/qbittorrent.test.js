// Module qbittorrent : chargé par le loader réel, face à un faux qBittorrent HTTP (WebUI API v2, cookie SID).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules-homelab/qbittorrent/backend/validate.js';
import * as P from '../../../modules-homelab/qbittorrent/backend/parse.js';
import { baseUrlOf, formBody, multipartBody, usesStopStart } from '../../../modules-homelab/qbittorrent/backend/client.js';
import { transitions } from '../../../modules-homelab/qbittorrent/backend/collect.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const USER = 'admin'; const PASS = 'qbit-very-secret-pass';
const H1 = 'a'.repeat(40); const H2 = 'b'.repeat(40); const H3 = 'c'.repeat(40);
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const torrent = (hash, over) => ({ name: `T-${hash.slice(0, 4)}`, size: 1000, progress: 0.5, state: 'downloading', dlspeed: 500, upspeed: 0, eta: 100, ratio: 0, category: 'films', tags: 'a, b', save_path: '/data', num_seeds: 3, num_leechs: 1, added_on: 1_700_000_000, ...over });
const freshWorld = () => ({
  sid: 'sid-1', n: 0, rid: 1, api: '2.11.2', alt: false, calls: [], loginFails: false, banned: false, down: false,
  torrents: { [H1]: torrent(H1), [H2]: torrent(H2, { state: 'uploading', progress: 1, dlspeed: 0, upspeed: 900, eta: 8640000, category: 'tv', completion_on: 1_700_000_100 }) },
  server: { dl_info_speed: 500, up_info_speed: 900, dl_info_data: 5000, up_info_data: 7000, dl_rate_limit: 0, up_rate_limit: 0, connection_status: 'connected', dht_nodes: 42, free_space_on_disk: 500 * 1024 ** 3 },
  categories: { films: { name: 'films', savePath: '/data/films' } }, tags: ['a', 'b'], pendingDelta: null,
});

async function fakeQbit({ world = freshWorld() } = {}) {
  const s = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const raw = Buffer.concat(chunks);
      const ctype = String(req.headers['content-type'] ?? '');
      const form = /urlencoded/.test(ctype) ? Object.fromEntries(new URLSearchParams(raw.toString('utf8'))) : null;
      world.calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), form, raw, ctype, cookie: req.headers.cookie, referer: req.headers.referer, origin: req.headers.origin });
      const send = (code, data, type = 'text/plain', extra = {}) => { res.statusCode = code; res.setHeader('content-type', type); for (const [k, v] of Object.entries(extra)) res.setHeader(k, v); res.end(typeof data === 'string' ? data : JSON.stringify(data)); };
      const m = `${req.method} ${url.pathname}`;
      if (m === 'POST /api/v2/auth/login') {
        if (world.banned) return send(403, 'Your IP address has been banned after too many failed authentication attempts.');
        if (world.loginFails || form?.username !== USER || form?.password !== PASS) return send(200, 'Fails.');
        world.n += 1; world.sid = `sid-${world.n}`;
        return send(200, 'Ok.', 'text/plain', { 'set-cookie': `SID=${world.sid}; HttpOnly; SameSite=Strict; path=/` });
      }
      if (m === 'POST /api/v2/auth/logout') return send(200, '');
      if (req.headers.cookie !== `SID=${world.sid}`) return send(403, 'Forbidden');
      if (world.down) return send(500, 'boom');
      const json = (d) => send(200, d, 'application/json');
      if (m === 'GET /api/v2/app/version') return send(200, 'v5.0.2');
      if (m === 'GET /api/v2/app/webapiVersion') return send(200, world.api);
      if (m === 'GET /api/v2/sync/maindata') {
        const full = url.searchParams.get('rid') === '0';
        if (full) return json({ rid: world.rid, full_update: true, torrents: structuredClone(world.torrents), categories: world.categories, tags: world.tags, server_state: world.server });
        const d = world.pendingDelta ?? {}; world.pendingDelta = null; world.rid += 1;
        return json({ rid: world.rid, ...d });
      }
      if (m === 'GET /api/v2/transfer/speedLimitsMode') return send(200, world.alt ? '1' : '0');
      if (m === 'POST /api/v2/transfer/toggleSpeedLimitsMode') { world.alt = !world.alt; world.server.use_alt_speed_limits = world.alt; return send(200, ''); }
      if (m === 'GET /api/v2/torrents/properties') return json({ save_path: '/data', total_size: 1000, share_ratio: 1.234, seeds: 3, peers: 1, comment: 'c', is_private: true });
      if (m === 'GET /api/v2/torrents/trackers') return json([{ url: 'https://tracker.example/announce/PASSKEY123?k=v', status: 2, num_seeds: 5, num_peers: 7, num_leeches: 1, num_downloaded: 9, msg: '', tier: 0 }]);
      if (m === 'GET /api/v2/torrents/files') return json([{ index: 0, name: 'a.mkv', size: 900, progress: 0.5, priority: 1, availability: 1 }]);
      if (m === 'GET /api/v2/sync/torrentPeers') return json({ peers: { '1.2.3.4:5': { ip: '1.2.3.4', port: 5, client: 'qB', progress: 1, dl_speed: 0, up_speed: 10, flags: 'U', country_code: 'fr' } } });
      if (m === 'POST /api/v2/torrents/add') return send(200, 'Ok.');
      if (/^POST \/api\/v2\/torrents\/(pause|stop|resume|start|recheck|reannounce|delete|setCategory|addTags|removeTags)$/.test(m)) {
        const name = url.pathname.split('/').pop();
        const ss = usesStopStart(world.api);
        if (!ss && (name === 'stop' || name === 'start')) return send(404, 'nf');
        if (ss && (name === 'pause' || name === 'resume')) return send(404, 'nf');
        return send(200, '');
      }
      return send(404, 'nf');
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  return { port: s.address().port, world };
}

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const mk = async (name, port, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'qbittorrent', name, config: { instanceName: name, baseUrl: `http://127.0.0.1:${port}`, username: USER, password: PASS, ignoreSslErrors: true, pollingIntervalSec: 5, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/qbittorrent/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}
const out = (r) => JSON.parse(r.content[0].text);
const posts = (world, path) => world.calls.filter((c) => c.method === 'POST' && c.path === `/api/v2/${path}`);

test('validation : hashes, URLs (SSRF), catégorie, tags, chemin, fichiers .torrent, URL de base', () => {
  assert.equal(V.hash(H1.toUpperCase()), H1); assert.deepEqual(V.hashes([H1, H1, H2]), [H1, H2]); assert.equal(V.hashes('all', { allowAll: true }), 'all');
  for (const bad of ['all', [], ['zz'], [H1 + 'a'], 'x']) assert.throws(() => V.hashes(bad), { code: 'invalid_input' }, String(bad));
  assert.equal(V.addUrl(`magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=x`).startsWith('magnet:'), true);
  assert.equal(V.addUrl('https://tracker.example/x.torrent'), 'https://tracker.example/x.torrent');
  for (const bad of ['file:///etc/passwd', 'ftp://x/y', 'http://localhost/x', 'http://127.0.0.1/x', 'http://[::1]/x', 'http://169.254.169.254/x', 'http://u:p@x.io/a', 'magnet:?dn=x']) assert.throws(() => V.addUrl(bad), { code: 'invalid_input' }, bad);
  assert.equal(V.addUrls(`https://a.io/1.torrent\n\n https://a.io/1.torrent \nhttps://b.io/2.torrent`).length, 2);
  assert.equal(V.category('films/4k'), 'films/4k'); assert.throws(() => V.category('../x'), { code: 'invalid_input' });
  assert.deepEqual(V.tags('a, b,,a'), ['a', 'b']); assert.throws(() => V.tags(['a,b']), { code: 'invalid_input' });
  assert.equal(V.savePath('/data/x'), '/data/x'); assert.equal(V.savePath('D:\\dl'), 'D:\\dl');
  for (const bad of ['rel/path', '/a/../b', '/a\n']) assert.throws(() => V.savePath(bad), { code: 'invalid_input' }, bad);
  const ok = V.torrentFiles([{ name: 'a b?.x', dataBase64: Buffer.from('d4:infod4:name1:aee').toString('base64') }]);
  assert.equal(ok[0].name, 'a b_.x.torrent'); assert.equal(ok[0].data[0], 0x64);
  assert.throws(() => V.torrentFiles([{ name: 'x', dataBase64: Buffer.from('MZ binaire').toString('base64') }]), { code: 'invalid_input' });
  assert.equal(baseUrlOf({ baseUrl: 'http://10.0.0.1:8080/qb/' }), 'http://10.0.0.1:8080/qb/');
  for (const bad of ['ftp://x', 'http://u:p@x', 'http://x/?a=1', 'nope', '']) assert.throws(() => baseUrlOf({ baseUrl: bad }), { code: 'invalid_target' }, bad);
});

test('encodage : form-urlencoded et multipart', () => {
  assert.equal(formBody({ hashes: [H1, H2], deleteFiles: true, x: undefined, c: 'a b&c' }), `hashes=${H1}%7C${H2}&deleteFiles=true&c=a+b%26c`);
  const m = multipartBody({ category: 'x' }, [{ name: 'a.torrent', data: Buffer.from('d1:ae') }]);
  const text = m.body.toString('latin1');
  assert.match(m.contentType, /^multipart\/form-data; boundary=/);
  assert.ok(text.includes('name="category"\r\n\r\nx') && text.includes('name="torrents"; filename="a.torrent"') && text.includes('d1:ae'));
  assert.equal(usesStopStart('2.11.2'), true); assert.equal(usesStopStart('2.9.3'), false); assert.equal(usesStopStart('3.0'), true);
});

test('normalisation : fusion incrémentale, ETA infinie, tags, compteurs', () => {
  const store = P.createStore();
  P.applyMaindata(store, { rid: 1, full_update: true, torrents: { [H1]: torrent(H1), [H2]: torrent(H2, { state: 'error' }) }, categories: { films: { name: 'films', savePath: '/f' } }, tags: ['a'], server_state: { dl_info_speed: 10, connection_status: 'firewalled' } });
  P.applyMaindata(store, { rid: 2, torrents: { [H1]: { state: 'stalledDL', dlspeed: 0, eta: 8640000 } }, tags: ['z'], server_state: { dl_info_speed: 20 } });
  const snap = P.buildSnapshot(store, Date.now());
  const t1 = snap.torrents.find((t) => t.hash === H1);
  assert.deepEqual([t1.state, t1.eta, t1.tags, t1.name], ['stalledDL', null, ['a', 'b'], `T-${H1.slice(0, 4)}`]);
  assert.deepEqual([snap.server.dlSpeed, snap.server.connectionStatus, snap.status], [20, 'firewalled', 'degraded']);
  assert.deepEqual([snap.counts.total, snap.counts.downloading, snap.counts.errored, snap.counts.active], [2, 1, 1, 1]); // l'actif restant : H2 (erreur) émet encore 900 o/s
  assert.deepEqual(snap.tags, ['a', 'z']); assert.equal(snap.categories.films, '/f');
  P.applyMaindata(store, { rid: 3, torrents_removed: [H2], tags_removed: ['z'], categories_removed: ['films'] });
  assert.equal(store.torrents.size, 1); assert.equal(store.tags.has('z'), false); assert.deepEqual(store.categories, {});
  assert.equal(P.serverOf({ connection_status: 'weird' }).connectionStatus, 'disconnected');
});

test('alertes : fin de téléchargement (sans rejeu initial), connexion, disque avec hystérésis', () => {
  const events = []; const ctx = { events: { emit: (type, payload) => events.push({ type, payload }) } };
  const st = { torrentStates: null, connection: null, lowDisk: false };
  const now = 1_700_000_200_000;
  const snap = (state, conn, free, completionOn = 1_700_000_190) => ({
    torrents: [{ hash: H1, name: 'Film', category: 'films', size: 10, state, progress: state === 'downloading' ? 0.9 : 1, completionOn }],
    server: { connectionStatus: conn, freeSpace: free },
  });
  const GB = 1024 ** 3; const cfg = { lowDiskThresholdGb: 20 };
  transitions(snap('uploading', 'connected', 100 * GB), ctx, { id: 'i' }, st, cfg, now); // baseline : rien
  transitions(snap('downloading', 'connected', 100 * GB), ctx, { id: 'i' }, st, cfg, now);
  transitions(snap('uploading', 'connected', 10 * GB), ctx, { id: 'i' }, st, cfg, now);
  transitions(snap('uploading', 'disconnected', 10 * GB), ctx, { id: 'i' }, st, cfg, now);
  transitions(snap('uploading', 'connected', 21 * GB), ctx, { id: 'i' }, st, cfg, now); // < +10 % : pas encore rétabli
  transitions(snap('uploading', 'connected', 30 * GB), ctx, { id: 'i' }, st, cfg, now);
  assert.deepEqual(events.map((e) => e.type), ['qbittorrent.torrent.completed', 'qbittorrent.disk.low_space', 'qbittorrent.connection.disconnected', 'qbittorrent.connection.recovered', 'qbittorrent.disk.recovered']);
  assert.deepEqual(events[0].payload, { hash: H1, name: 'Film', category: 'films', size: 10 });
  // un vieux torrent terminé (recheck) ne déclenche pas d'événement
  const old = { torrentStates: new Map([[H1, 'checkingDL']]), connection: 'connected', lowDisk: false }; events.length = 0;
  transitions(snap('uploading', 'connected', 100 * GB, 1_600_000_000), ctx, { id: 'i' }, old, cfg, now);
  assert.equal(events.length, 0);
});

test('collecte : session SID, reconnexion transparente sur 403, deltas, droits et secrets', async () => {
  const { port, world } = await fakeQbit();
  const { mk, call, viewer, admin, app, repos } = await setup();
  const inst = await mk('qB-1', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const login = world.calls.find((c) => c.path === '/api/v2/auth/login');
  assert.equal(login.ctype, 'application/x-www-form-urlencoded'); assert.deepEqual(login.form, { username: USER, password: PASS });
  assert.equal(login.referer, `http://127.0.0.1:${port}/`); assert.equal(login.origin, `http://127.0.0.1:${port}`);
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.deepEqual([s.server.dlSpeed, s.server.upSpeed, s.server.altSpeed, s.server.connectionStatus, s.server.dhtNodes], [500, 900, false, 'connected', 42]);
  assert.deepEqual([s.counts.total, s.counts.downloading, s.counts.seeding], [2, 1, 1]);
  assert.equal(s.top[0].hash, H1); assert.equal(s.categories.films, '/data/films');
  // 2ᵉ collecte : différentielle (rid > 0), même SID, une seule connexion
  world.pendingDelta = { torrents: { [H1]: { progress: 0.8, dlspeed: 800 } }, server_state: { dl_info_speed: 800 } };
  await call(inst, 'POST', '/refresh');
  assert.equal(world.calls.filter((c) => c.path === '/api/v2/sync/maindata').at(-1).query.rid, '1');
  assert.equal((await call(inst, 'GET', '/latest')).json().snapshot.server.dlSpeed, 800);
  assert.equal(posts(world, 'auth/login').length, 1);
  // session expirée côté qBittorrent : 403 → re-login transparent (un seul), la collecte réussit
  world.sid = 'expired-elsewhere';
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  assert.equal(posts(world, 'auth/login').length, 2);
  assert.ok(world.calls.at(-1).cookie.startsWith('SID=sid-'));
  // droits
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  const shown = (await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json().config;
  assert.equal(shown.password, '********');
  assert.equal((await app.inject({ method: 'GET', url: '/api/modules/qbittorrent/instances/inconnue/latest', headers: admin })).statusCode, 404);
  // injoignable : 2 échecs → down + alerte ; retour → recovered
  world.down = true;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  world.down = false;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const types = repos.events._all.map((e) => e.type);
  assert.ok(types.includes('qbittorrent.server.offline') && types.includes('qbittorrent.server.recovered'));
  assert.equal(JSON.stringify(repos.events._all).includes(PASS), false);
});

test('mauvais identifiants / IP bannie : codes AUTH et BANNED, jamais le mot de passe', async () => {
  const { port, world } = await fakeQbit();
  const { mk, call, app, admin } = await setup();
  const inst = await mk('qB-1', port);
  const base = { baseUrl: `http://127.0.0.1:${port}`, username: USER };
  const t = (payload) => app.inject({ method: 'POST', url: '/api/modules/qbittorrent/test-connection', headers: admin, payload }).then((r) => r.json());
  assert.deepEqual(await t({ ...base, password: 'wrong' }), { ok: false, error: 'AUTH' });
  world.banned = true;
  assert.deepEqual(await t({ ...base, password: PASS }), { ok: false, error: 'BANNED' });
  world.banned = false;
  const ok = await t({ ...base, password: PASS });
  assert.deepEqual([ok.ok, ok.version, ok.webApiVersion], [true, 'v5.0.2', '2.11.2']);
  // mot de passe masqué → réutilise le secret stocké, mais seulement pour la même cible et le même compte
  assert.equal((await t({ ...base, password: '********', instanceId: inst.id })).ok, true);
  assert.equal((await t({ baseUrl: 'http://127.0.0.1:1', username: USER, password: '********', instanceId: inst.id })).error, 'password_required');
  assert.equal((await t({ ...base, username: 'autre', password: '********', instanceId: inst.id })).error, 'password_required');
  const r = await call(inst, 'POST', '/refresh');
  assert.equal(r.statusCode, 200);
});

test('actions : ajout (magnet / fichier), contrôle, suppression gardée, Turtle idempotent, inspection', async () => {
  const { port, world } = await fakeQbit();
  const { mk, call, viewer, repos } = await setup();
  const inst = await mk('qB-1', port);
  const magnet = `magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=x`;
  assert.equal((await call(inst, 'POST', '/torrents/add', undefined, { urls: magnet })).statusCode, 200);
  let add = posts(world, 'torrents/add').at(-1);
  assert.equal(add.ctype, 'application/x-www-form-urlencoded');
  assert.deepEqual([add.form.urls, add.form.paused, add.form.stopped], [magnet, 'false', 'false']);
  const file = { name: 'x.torrent', dataBase64: Buffer.from('d4:infod4:name1:aee').toString('base64') };
  const r2 = await call(inst, 'POST', '/torrents/add', undefined, { urls: 'https://a.io/1.torrent', files: [file], category: 'films', tags: ['a', 'b'], savePath: '/data/x', paused: true });
  assert.equal(r2.statusCode, 200, r2.body);
  add = posts(world, 'torrents/add').at(-1);
  assert.match(add.ctype, /^multipart\/form-data; boundary=/);
  const body = add.raw.toString('latin1');
  for (const frag of ['name="category"\r\n\r\nfilms', 'name="tags"\r\n\r\na,b', 'name="savepath"\r\n\r\n/data/x', 'name="paused"\r\n\r\ntrue', 'filename="x.torrent"', 'https://a.io/1.torrent']) assert.ok(body.includes(frag), frag);
  for (const bad of [{ urls: 'http://localhost/x' }, { urls: 'file:///etc/passwd' }, {}, { urls: magnet, savePath: 'rel' }]) assert.equal((await call(inst, 'POST', '/torrents/add', undefined, bad)).statusCode, 400, JSON.stringify(bad));
  assert.equal((await call(inst, 'POST', '/torrents/add', viewer, { urls: magnet })).statusCode, 403);
  // contrôle (qBittorrent ≥ 5 : stop/start)
  assert.equal((await call(inst, 'POST', '/torrents/pause', undefined, { hashes: [H1, H2] })).statusCode, 200);
  assert.equal(posts(world, 'torrents/stop').at(-1).form.hashes, `${H1}|${H2}`);
  assert.equal((await call(inst, 'POST', '/torrents/resume', undefined, { hashes: 'all' })).statusCode, 200);
  assert.equal(posts(world, 'torrents/start').at(-1).form.hashes, 'all');
  for (const a of ['recheck', 'reannounce']) assert.equal((await call(inst, 'POST', `/torrents/${a}`, undefined, { hashes: [H1] })).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/torrents/pause', undefined, { hashes: ['nope'] })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/torrents/category', undefined, { hashes: [H1], category: 'tv' })).statusCode, 200);
  assert.deepEqual(posts(world, 'torrents/setCategory').at(-1).form, { hashes: H1, category: 'tv' });
  assert.equal((await call(inst, 'POST', '/torrents/tags/add', undefined, { hashes: [H1], tags: ['x', 'y'] })).statusCode, 200);
  assert.equal(posts(world, 'torrents/addTags').at(-1).form.tags, 'x,y');
  // suppression : deleteFiles explicite, confirm exigé avec fichiers, jamais « all »
  assert.equal((await call(inst, 'POST', '/torrents/delete', undefined, { hashes: [H1] })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/torrents/delete', undefined, { hashes: [H1], deleteFiles: true })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/torrents/delete', undefined, { hashes: ['all'], deleteFiles: false })).statusCode, 400);
  assert.equal(posts(world, 'torrents/delete').length, 0);
  assert.equal((await call(inst, 'POST', '/torrents/delete', undefined, { hashes: [H1], deleteFiles: false })).statusCode, 200);
  assert.equal(posts(world, 'torrents/delete').at(-1).form.deleteFiles, 'false');
  assert.equal((await call(inst, 'POST', '/torrents/delete', undefined, { hashes: [H2], deleteFiles: true, confirm: true })).statusCode, 200);
  assert.deepEqual(posts(world, 'torrents/delete').at(-1).form, { hashes: H2, deleteFiles: 'true' });
  assert.equal((await call(inst, 'POST', '/torrents/delete', viewer, { hashes: [H1], deleteFiles: false })).statusCode, 403);
  // Turtle : idempotent
  const before = posts(world, 'transfer/toggleSpeedLimitsMode').length;
  assert.equal((await call(inst, 'POST', '/transfer/toggle-alt-speed', undefined, { enabled: true })).json().altSpeed, true);
  assert.equal((await call(inst, 'POST', '/transfer/toggle-alt-speed', undefined, { enabled: true })).json().altSpeed, true);
  assert.equal(posts(world, 'transfer/toggleSpeedLimitsMode').length, before + 1);
  assert.equal((await call(inst, 'POST', '/transfer/toggle-alt-speed', undefined, {})).json().altSpeed, false);
  assert.equal((await call(inst, 'POST', '/transfer/pause-all')).statusCode, 200);
  // ancienne API (< 2.11) : pause/resume
  world.api = '2.9.3';
  const { port: p2, world: w2 } = await fakeQbit({ world: { ...freshWorld(), api: '2.9.3' } });
  const old = await mk('qB-old', p2);
  assert.equal((await call(old, 'POST', '/torrents/pause', undefined, { hashes: [H1] })).statusCode, 200);
  assert.equal(posts(w2, 'torrents/pause').length, 1);
  // inspection : passkey de tracker jamais exposé
  const tr = (await call(inst, 'GET', `/torrents/${H1}/trackers`, viewer)).json().data;
  assert.deepEqual([tr[0].url, tr[0].status, tr[0].seeds], ['https://tracker.example', 'working', 5]);
  assert.equal(JSON.stringify(tr).includes('PASSKEY'), false);
  assert.equal((await call(inst, 'GET', `/torrents/${H1}/peers`, viewer)).json().data[0].ip, '1.2.3.4');
  assert.equal((await call(inst, 'GET', `/torrents/${H1}/files`, viewer)).json().data[0].name, 'a.mkv');
  assert.equal((await call(inst, 'GET', `/torrents/${H1}/properties`, viewer)).json().data.shareRatio, 1.23);
  assert.equal((await call(inst, 'GET', '/torrents/zz/files', viewer)).statusCode, 400);
  await new Promise((r) => setTimeout(r, 50));
  const ev = JSON.stringify(repos.events._all);
  assert.ok(ev.includes('qbittorrent.action') && !ev.includes('a.io/1.torrent') && !ev.includes(PASS));
});

test('MCP : outils, drapeaux readOnly/destructive, exécution et garde-fous', async () => {
  const { port, world } = await fakeQbit();
  const { mk, client } = await setup();
  const inst = await mk('qB-1', port);
  const c = await client();
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('qbittorrent_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['qbittorrent_add_magnet', 'qbittorrent_control_torrents', 'qbittorrent_get_transfer_stats', 'qbittorrent_list_torrents', 'qbittorrent_toggle_alt_speed']);
  const hint = (n) => tools.find((t) => t.name === n).annotations;
  assert.equal(hint('qbittorrent_get_transfer_stats').readOnlyHint, true); assert.equal(hint('qbittorrent_list_torrents').readOnlyHint, true);
  assert.equal(hint('qbittorrent_control_torrents').destructiveHint, true); assert.equal(hint('qbittorrent_add_magnet').destructiveHint, true);
  const a = (name, args) => c.callTool({ name, arguments: { instanceId: inst.id, ...args } });
  const st = out(await a('qbittorrent_get_transfer_stats', {}));
  assert.deepEqual([st.downloadSpeedBps, st.uploadSpeedBps, st.altSpeedEnabled, st.counts.total], [500, 900, false, 2]);
  assert.equal(JSON.stringify(st).includes(PASS), false);
  const dl = out(await a('qbittorrent_list_torrents', { filter: 'downloading' }));
  assert.deepEqual([dl.total, dl.torrents[0].hash, dl.torrents[0].progressPct], [1, H1, 50]);
  assert.equal(out(await a('qbittorrent_list_torrents', { search: 'T-bbbb' })).total, 1);
  assert.equal(out(await a('qbittorrent_add_magnet', { urls: [`magnet:?xt=urn:btih:${'a'.repeat(40)}`], category: 'films' })).added, 1);
  assert.equal((await a('qbittorrent_add_magnet', { urls: ['http://127.0.0.1/x.torrent'] }).catch((e) => ({ isError: true, e }))).isError, true);
  assert.equal(out(await a('qbittorrent_control_torrents', { hashes: [H1], action: 'pause' })).ok, true);
  // suppression : fichiers => confirm obligatoire
  assert.equal((await a('qbittorrent_control_torrents', { hashes: [H1], action: 'delete', deleteFiles: true })).isError, true);
  assert.equal(posts(world, 'torrents/delete').length, 0);
  assert.equal(out(await a('qbittorrent_control_torrents', { hashes: [H1], action: 'delete', deleteFiles: true, confirm: true })).deleteFiles, true);
  assert.equal(out(await a('qbittorrent_toggle_alt_speed', { enabled: true })).altSpeedEnabled, true);
  assert.equal(out(await a('qbittorrent_toggle_alt_speed', { enabled: true })).altSpeedEnabled, true);
  assert.equal(posts(world, 'transfer/toggleSpeedLimitsMode').length, 1);
});
