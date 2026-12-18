// Module web-server : runtime réel (service d'écoute + interface de fichiers du cœur) face à de vrais sockets sur 127.0.0.1.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createListenerManager } from './listeners/index.js';
import { createStorageService } from './storage/service.js';
import { createMemoryAccessRepo } from './storage/access.js';
import { createScopedDb } from './module-loader/scoped-db.js';
import { createRuntime } from '../../../modules/web-server/backend/runtime.js';
import { readConfig } from '../../../modules/web-server/backend/config.js';
import { parseRange, decodePath } from '../../../modules/web-server/backend/site.js';
import { hashPassword, verifyPassword, signLink, verifyLink, createLockout, parseBasic } from '../../../modules/web-server/backend/auth.js';
import { createStats, aggregate, percentile } from '../../../modules/web-server/backend/stats.js';
import * as mcp from '../../../modules/web-server/backend/mcp.js';
import { runtime as moduleRuntime } from '../../../modules/web-server/backend/state.js';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

function fakeDb() {
  const cols = new Map();
  const get = (o, k) => o[k];
  const match = (d, f) => Object.entries(f).every(([k, v]) => {
    const x = get(d, k);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$gte' in v) return x >= v.$gte;
      if ('$regex' in v) return new RegExp(v.$regex).test(x);
      return false;
    }
    return x === v;
  });
  const make = () => {
    const rows = [];
    const cursor = (f = {}) => {
      let r = rows.filter((d) => match(d, f));
      const c = {
        sort(s) { const [[k, dir]] = Object.entries(s); r = [...r].sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * dir); return c; },
        limit(n) { r = r.slice(0, n); return c; },
        toArray: async () => r.map((x) => structuredClone(x)),
      };
      return c;
    };
    return {
      rows, find: cursor, createIndex: async () => 'ok',
      findOne: async (f) => { const r = rows.find((d) => match(d, f)); return r ? structuredClone(r) : null; },
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      deleteOne: async (f) => { const i = rows.findIndex((d) => match(d, f)); if (i >= 0) rows.splice(i, 1); return {}; },
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return {}; d = { ...Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v !== 'object')), ...(u.$setOnInsert ?? {}) }; rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return {};
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, cols };
}

const FM_MANIFEST = { federation: { files: { protocolKey: 'transport', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', serveAccessKey: 'serveAccess' } } };

async function setup({ files = {}, serveAccess = 'read', srcSatellite = null, siteNode = null } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-web-'));
  for (const [p, content] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), content); }
  const registry = new Map([['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM_MANIFEST }]]);
  const all = [{ id: 'src', name: 'Docs', enabled: true, satelliteId: srcSatellite, config: { transport: 'local', basePath: dir, serveAccess } }];
  const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: srcSatellite }) };
  const storage = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
  const listeners = createListenerManager({ log: { warn() {} }, policy: { minPort: 1, denyPorts: [] } });
  const events = [];
  const raw = fakeDb();
  const enc = new Map();
  const ctx = {
    moduleId: 'web-server', logger: { warn() {} }, db: createScopedDb(raw, 'web-server'), storage, listeners: listeners.forModule('web-server'),
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) },
    crypto: { encrypt: (v, aad) => { const k = `${enc.size}`; enc.set(k, [v, aad]); return { ref: k }; }, decrypt: (p, aad) => { const [v, a] = enc.get(p.ref); assert.equal(a, aad); return v; } },
    getInstanceAlertThreshold: async () => null,
  };
  const rt = createRuntime(); rt.init(ctx);
  cleanups.push(async () => { await listeners.closeAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
  const instance = async (config, id = 's1') => ({ id, name: id, satelliteId: siteNode, config: { source: 'file-manager:src', bindAddress: '127.0.0.1', hosts: 'site.test', httpPort: await freePort(), ...config } });
  return { dir, rt, ctx, events, raw, instance, listeners, freePort };
}

const get = (port, p, { host = 'site.test', method = 'GET', headers = {}, secure = false, raw = false } = {}) => new Promise((resolve, reject) => {
  const mod = secure ? https : http;
  const r = mod.request({ host: '127.0.0.1', port, path: p, method, headers: { host, ...headers }, rejectUnauthorized: false, servername: host, agent: false }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => { const body = Buffer.concat(chunks); resolve({ status: res.statusCode, headers: res.headers, body: raw ? body : body.toString() }); });
  });
  r.on('error', reject); r.end();
});

const SITE = { 'index.html': '<h1>home</h1>', 'a.txt': 'hello world', 'sub/index.htm': 'sub-index', 'sub/page.txt': 'p', 'docs/readme.md': 'readme', '.secret': 'x', 'private/key.pem': 'k', 'big.txt': 'x'.repeat(5000), 'data.bin': '0123456789', 'e404.html': 'custom-404' };

test('fichiers : document par défaut, sous-dossiers, redirection, 404 et chemins hostiles', async () => {
  const { rt, instance } = await setup({ files: SITE });
  const inst = await instance({ denyGlobs: 'private/**', errorPage404: 'e404.html' });
  const st = await rt.apply(inst);
  const port = st.cfg.httpPort;
  assert.equal((await get(port, '/')).body, '<h1>home</h1>', 'index.html par défaut sur /');
  assert.equal((await get(port, '/index.html')).status, 200);
  assert.equal((await get(port, '/sub')).status, 301);
  assert.equal((await get(port, '/sub')).headers.location, '/sub/');
  assert.equal((await get(port, '/sub/')).body, 'sub-index', 'index.htm trouvé dans la liste des documents par défaut');
  assert.equal((await get(port, '/a.txt')).headers['content-type'], 'text/plain; charset=utf-8');
  const miss = await get(port, '/nope.txt'); assert.equal(miss.status, 404); assert.equal(miss.body, 'custom-404');
  assert.equal((await get(port, '/.secret')).status, 404, 'dotfile refusé');
  assert.equal((await get(port, '/private/key.pem')).status, 404, 'motif interdit');
  for (const bad of ['/%2e%2e/etc/passwd', '/a%2f..%2f..%2fx', '/..%5c..%5cx', '/%00', '/%zz']) {
    const r = await get(port, bad); assert.ok([400, 404].includes(r.status), `${bad} → ${r.status}`); assert.doesNotMatch(r.body, /root:|passwd/);
  }
  assert.equal((await get(port, '/', { method: 'POST' })).status, 405);
  assert.equal((await get(port, '/a.txt', { host: 'autre.test' })).status, 404, "hôte inconnu : pas de site par défaut");
});

test('page par défaut du site, listage de dossier et repli SPA', async () => {
  const { rt, instance } = await setup({ files: { 'welcome.html': 'welcome', 'app/inner.txt': 'i', 'z/index.html': 'zz', 'spa.html': 'spa-shell', 'app2.js': '1' } });
  let st = await rt.apply(await instance({ defaultPage: 'welcome.html' }));
  let port = st.cfg.httpPort;
  assert.equal((await get(port, '/')).body, 'welcome', 'aucun index : la page par défaut du site est servie');
  assert.equal((await get(port, '/app/')).body, 'welcome', 'idem pour tout dossier sans index');
  assert.equal((await get(port, '/z/')).body, 'zz', "l'index du dossier est prioritaire");
  st = await rt.apply(await instance({ directoryListing: true, httpPort: port }));
  const l = await get(port, '/app/'); assert.equal(l.status, 200); assert.match(l.body, /inner\.txt/); assert.match(l.headers['content-security-policy'], /default-src 'none'/);
  const root = await get(port, '/'); assert.equal(root.status, 200, 'listage de la racine'); assert.match(root.body, /welcome\.html/); assert.doesNotMatch(root.body, /\.secret/);
  st = await rt.apply(await instance({ spaFallback: true, indexFiles: 'spa.html', httpPort: port }));
  assert.equal((await get(port, '/route/profond', { headers: { accept: 'text/html' } })).body, 'spa-shell');
  assert.equal((await get(port, '/missing.js', { headers: { accept: 'text/html' } })).status, 404, "une ressource avec extension n'est pas remplacée par la SPA");
});

test('en-têtes : ETag/304, plage, HEAD, compression, cache, CORS, en-têtes perso', async () => {
  const { rt, instance } = await setup({ files: SITE });
  const st = await rt.apply(await instance({ customHeaders: 'X-Frame-Options: DENY', corsOrigins: 'https://app.test', cacheRules: '**.txt: 600', hstsSeconds: 3600 }));
  const port = st.cfg.httpPort;
  const a = await get(port, '/a.txt');
  assert.equal(a.headers['x-frame-options'], 'DENY'); assert.equal(a.headers['x-content-type-options'], 'nosniff'); assert.equal(a.headers['cache-control'], 'public, max-age=600');
  assert.equal(a.headers['strict-transport-security'], undefined, 'HSTS jamais en HTTP clair');
  assert.equal((await get(port, '/a.txt', { headers: { origin: 'https://app.test' } })).headers['access-control-allow-origin'], 'https://app.test');
  assert.equal((await get(port, '/a.txt', { headers: { origin: 'https://evil.test' } })).headers['access-control-allow-origin'], undefined);
  assert.equal((await get(port, '/a.txt', { headers: { 'if-none-match': a.headers.etag } })).status, 304);
  assert.equal((await get(port, '/a.txt', { headers: { 'if-modified-since': a.headers['last-modified'] } })).status, 304);
  const head = await get(port, '/a.txt', { method: 'HEAD' }); assert.equal(head.headers['content-length'], '11'); assert.equal(head.body, '');
  const r = await get(port, '/data.bin', { headers: { range: 'bytes=2-5' } });
  assert.equal(r.status, 206); assert.equal(r.body, '2345'); assert.equal(r.headers['content-range'], 'bytes 2-5/10');
  assert.equal((await get(port, '/data.bin', { headers: { range: 'bytes=-3' } })).body, '789');
  assert.equal((await get(port, '/data.bin', { headers: { range: 'bytes=50-60' } })).status, 416);
  const gz = await get(port, '/big.txt', { headers: { 'accept-encoding': 'gzip' }, raw: true });
  assert.equal(gz.headers['content-encoding'], 'gzip'); assert.equal(zlib.gunzipSync(gz.body).toString(), 'x'.repeat(5000));
  const br = await get(port, '/big.txt', { headers: { 'accept-encoding': 'br, gzip' }, raw: true });
  assert.equal(br.headers['content-encoding'], 'br'); assert.equal(zlib.brotliDecompressSync(br.body).length, 5000);
  assert.equal((await get(port, '/data.bin', { headers: { 'accept-encoding': 'gzip' } })).headers['content-encoding'], undefined, 'binaire non compressé');
});

test('deux sites sur le même port (FQDN différents) ; conflit signalé par un site « down »', async () => {
  const { rt, instance, freePort } = await setup({ files: SITE });
  const port = await freePort();
  const a = await rt.apply(await instance({ hosts: 'a.test', httpPort: port }, 'a'));
  const b = await rt.apply(await instance({ hosts: 'b.test', httpPort: port, rootPath: 'sub' }, 'b'));
  assert.equal(a.bindError, null); assert.equal(b.bindError, null);
  assert.equal((await get(port, '/', { host: 'a.test' })).body, '<h1>home</h1>');
  assert.equal((await get(port, '/', { host: 'b.test' })).body, 'sub-index');
  const c = await rt.apply(await instance({ hosts: 'a.test', httpPort: port }, 'c'));
  assert.equal(c.bindError, 'HOST_CONFLICT');
  const h = await rt.health(c, { force: true });
  assert.equal(h.status, 'down'); assert.ok(h.issues.includes('HOST_CONFLICT'));
  assert.equal((await get(port, '/', { host: 'a.test' })).status, 200, "le site existant n'est pas perturbé");
});

test('authentification : Basic (verrouillage), jeton, lien signé, IP, chemins publics', async () => {
  const { rt, instance, ctx } = await setup({ files: { ...SITE, 'public/open.txt': 'open' } });
  const st = await rt.apply(await instance({ authBasic: true, authToken: true, publicGlobs: 'public/**', ipDeny: '203.0.113.0/24' }));
  const port = st.cfg.httpPort;
  const users = ctx.db.forInstance('s1').collection('users');
  const { salt, hash } = await hashPassword('s3cret-pass');
  await users.updateOne({ name: 'alice' }, { $set: { name: 'alice', salt, hash, enabled: true } }, { upsert: true });
  const basic = (u, p) => ({ authorization: `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}` });
  const none = await get(port, '/a.txt'); assert.equal(none.status, 401); assert.match(none.headers['www-authenticate'], /^Basic realm=/);
  assert.equal((await get(port, '/public/open.txt')).body, 'open');
  assert.equal((await get(port, '/a.txt', { headers: basic('alice', 's3cret-pass') })).body, 'hello world');
  assert.equal((await get(port, '/a.txt', { headers: basic('alice', 'mauvais') })).status, 401);
  // jeton d'API
  const { newToken } = await import('../../../modules/web-server/backend/auth.js');
  const t = newToken();
  await ctx.db.forInstance('s1').collection('tokens').insertOne({ tid: 'x', name: 'ci', hash: t.hash, prefix: t.prefix, expiresAt: null });
  assert.equal((await get(port, '/a.txt', { headers: { authorization: `Bearer ${t.token}` } })).body, 'hello world');
  assert.equal((await get(port, '/a.txt', { headers: { authorization: 'Bearer owsk_invalide00000' } })).status, 401);
  // lien signé : valable pour CE chemin seulement
  const secret = await rt.linkSecret(rt.get('s1'));
  const exp = Math.floor(Date.now() / 1000) + 60;
  const sig = signLink(secret, '/a.txt', exp);
  assert.equal((await get(port, `/a.txt?_olsig=${sig}`)).body, 'hello world');
  assert.equal((await get(port, `/sub/page.txt?_olsig=${sig}`)).status, 401);
  assert.equal((await get(port, `/a.txt?_olsig=${signLink(secret, '/a.txt', exp - 120)}`)).status, 401, 'lien expiré');
  // verrouillage progressif : 5 échecs libres puis 429
  for (let i = 0; i < 6; i++) await get(port, '/a.txt', { headers: basic('bob', `x${i}`) });
  assert.equal((await get(port, '/a.txt', { headers: basic('bob', 'encore') })).status, 429);
  // pas de secret dans le journal d'accès
  await new Promise((r) => setTimeout(r, 50));
  const logs = JSON.stringify(ctx.db.forInstance('s1').collection('access') && (await rt.logs('s1', { limit: 500 })));
  assert.doesNotMatch(logs, /s3cret-pass|owsk_|Basic |Bearer /);
  assert.ok(st.stats.current().authFail >= 7);
});

test('liste blanche / liste noire d\'IP et limitation de débit', async () => {
  const { rt, instance } = await setup({ files: SITE });
  let st = await rt.apply(await instance({ ipDeny: '127.0.0.1' }));
  const port = st.cfg.httpPort;
  assert.equal((await get(port, '/a.txt')).status, 403);
  st = await rt.apply(await instance({ ipAllow: '10.0.0.0/8', httpPort: port }));
  assert.equal((await get(port, '/a.txt')).status, 403);
  st = await rt.apply(await instance({ ipAllow: '127.0.0.0/8', rateLimitPerMin: 3, httpPort: port }));
  const codes = []; for (let i = 0; i < 5; i++) codes.push((await get(port, '/a.txt')).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
});

test('source : seulement les sources publiables du nœud du site ; erreurs génériques', async () => {
  let t = await setup({ files: SITE, serveAccess: 'none' });
  let st = await t.rt.apply(await t.instance({}));
  assert.equal((await get(st.cfg.httpPort, '/a.txt')).status, 503, 'source non publiable = indisponible, sans détail');
  assert.equal((await t.rt.health(st, { force: true })).status, 'degraded');
  t = await setup({ files: SITE, srcSatellite: 'sat-1' });
  st = await t.rt.apply(await t.instance({}));
  assert.equal((await get(st.cfg.httpPort, '/a.txt')).status, 503, "un site du maître ne lit pas une source d'un satellite");
  t = await setup({ files: SITE, srcSatellite: 'sat-1' });
  assert.deepEqual((await t.ctx.storage.list({ serve: true, node: 'sat-1' })).map((s) => s.ref), ['file-manager:src'], 'même nœud : visible (lecture locale au satellite : phase satellite)');
  t = await setup({ files: SITE });
  const bad = await t.rt.apply(await t.instance({ source: 'pas une source' }));
  assert.ok(bad.errors.includes('SOURCE')); assert.equal(bad.bindError, 'INVALID_CONFIG');
  assert.equal((await t.rt.health(bad, { force: true })).status, 'down');
});

test('HTTPS : certificat auto-signé généré, SNI, redirection HTTP→HTTPS, HSTS', async () => {
  const { rt, instance, freePort, ctx } = await setup({ files: SITE });
  const httpsPort = await freePort();
  const st = await rt.apply(await instance({ httpsPort, tlsSource: 'selfsigned', redirectHttps: true, hstsSeconds: 600 }));
  assert.equal(st.bindError, null); assert.ok(st.certNotAfter);
  const r = await get(httpsPort, '/a.txt', { secure: true });
  assert.equal(r.body, 'hello world'); assert.equal(r.headers['strict-transport-security'], 'max-age=600');
  const redir = await get(st.cfg.httpPort, '/a.txt?x=1');
  assert.equal(redir.status, 301); assert.equal(redir.headers.location, `https://site.test:${httpsPort}/a.txt?x=1`);
  // le certificat est conservé chiffré et réutilisé (pas de régénération à chaque cycle)
  const stamp = (await ctx.db.forInstance('s1').collection('certs').findOne({ key: 'selfsigned' })).createdAt;
  await rt.apply(await instance({ httpsPort, tlsSource: 'selfsigned', httpPort: st.cfg.httpPort }));
  assert.equal(String((await ctx.db.forInstance('s1').collection('certs').findOne({ key: 'selfsigned' })).createdAt), String(stamp));
  const doc = JSON.stringify(await ctx.db.forInstance('s1').collection('certs').findOne({ key: 'selfsigned' }));
  assert.doesNotMatch(doc, /PRIVATE KEY/, 'clé privée jamais en clair en base');
  await rt.regenerateCert(await instance({ httpsPort, tlsSource: 'selfsigned', httpPort: st.cfg.httpPort }));
  assert.equal((await get(httpsPort, '/a.txt', { secure: true })).status, 200);
});

test('santé, événements aux transitions, statistiques et journal', async () => {
  const { rt, instance, events, ctx } = await setup({ files: SITE });
  const inst = await instance({});
  const r = await rt.sync(inst); assert.equal(r.status, 'ok');
  const port = rt.get('s1').cfg.httpPort;
  await get(port, '/a.txt'); await get(port, '/a.txt'); await get(port, '/missing'); await get(port, '/data.bin', { headers: { range: 'bytes=0-1' } });
  await new Promise((res) => setTimeout(res, 50));
  const stats = await rt.stats('s1', { range: '1h', admin: true });
  assert.equal(stats.totals.req, 4); assert.equal(stats.totals.classes[2], 3); assert.equal(stats.totals.classes[4], 1); assert.equal(stats.totals.range, 1);
  assert.equal(stats.topFiles[0].key, '/a.txt'); assert.ok(stats.totals.uniqueVisitors === 1 && stats.topIps?.[0].key === '127.0.0.1');
  assert.equal((await rt.stats('s1', { range: '1h', admin: false })).topIps, undefined, 'IP réservées à l\'admin');
  const logs = await rt.logs('s1', { status: 404 }); assert.equal(logs.length, 1); assert.equal(logs[0].path, '/missing');
  // MCP : aucune IP brute, aucune configuration
  moduleRuntime.init(ctx);
  const tail = await mcp.tailAccessLog({ limit: 10 }, { instance: { ...inst, id: 's1' } });
  assert.equal(tail.entries.length, 4); assert.ok(tail.entries.every((e) => e.ip === '127.0.x.x'), 'IP masquées pour l\'IA');
  assert.equal(JSON.stringify(await mcp.getStats({ range: '1h' }, { instance: { ...inst, id: 's1' } })).includes('127.0.0.1'), false);
  await rt.sync(inst);
  assert.ok(events.some((e) => e.type === 'web-server.stats' && e.payload.req === 4));
});

test('unités : plages, décodage de chemin, configuration, statistiques', () => {
  assert.deepEqual(parseRange('bytes=0-4', 10), { start: 0, end: 4 });
  assert.deepEqual(parseRange('bytes=5-', 10), { start: 5, end: 9 });
  assert.deepEqual(parseRange('bytes=-4', 10), { start: 6, end: 9 });
  assert.equal(parseRange('bytes=10-12', 10), 'invalid');
  assert.equal(parseRange('bytes=0-1,3-4', 10), null, 'plages multiples : réponse complète');
  assert.equal(parseRange(undefined, 10), null);
  assert.deepEqual(decodePath('/a/b%20c/'), ['a', 'b c']);
  assert.equal(decodePath('/a/%2e%2e/b'), null); assert.equal(decodePath('/a%2fb'), null); assert.equal(decodePath('/a%5cb'), null); assert.equal(decodePath('/%00'), null);
  const { cfg, errors } = readConfig({ hosts: 'A.test, *.b.test', httpPort: '8080', source: 'file-manager:abc', customHeaders: 'X-A: 1\nContent-Length: 5\nbad header', cacheRules: '*.js: 60\nbroken', rootPath: '../x', ipAllow: '10.0.0.0/8,nope' });
  assert.deepEqual(cfg.hosts, ['a.test', '*.b.test']);
  for (const e of ['HEADERS', 'CACHE', 'ROOT_PATH', 'IP']) assert.ok(errors.includes(e), e);
  assert.deepEqual(cfg.headers, [['X-A', '1']]);
  assert.equal(readConfig({ source: 'file-manager:abc', httpPort: 80 }).cfg.isDefault, true, 'sans FQDN : site par défaut');
  assert.deepEqual(parseBasic(`Basic ${Buffer.from('u:p:q').toString('base64')}`), { user: 'u', password: 'p:q' });
  assert.equal(parseBasic('Basic !!!'), null);
  const lock = createLockout({ now: () => 0 }); for (let i = 0; i < 7; i++) lock.fail('k'); assert.ok(lock.blockedFor('k') > 0); lock.ok('k'); assert.equal(lock.blockedFor('k'), 0);
  assert.equal(verifyLink('s', '/a', 'bad'), false);
  const s = createStats({ now: () => 120_000 });
  for (let i = 0; i < 100; i++) s.record({ status: 200, bytes: 10, ms: i < 95 ? 3 : 400, path: '/p', ip: '1.1.1.1' });
  const [doc] = s.drain({ all: true });
  assert.equal(percentile(doc.lat, 0.5), 5); assert.equal(percentile(doc.lat, 0.99), 500);
  assert.equal(aggregate([doc]).totals.req, 100);
  assert.equal(JSON.stringify(doc.uniq).includes('1.1.1.1'), false, 'visiteurs uniques : jamais d\'IP en clair');
});

test('vérification de mot de passe : compte inconnu, mauvais mot de passe', async () => {
  const rec = await hashPassword('abcdefgh');
  assert.equal(await verifyPassword('abcdefgh', rec), true);
  assert.equal(await verifyPassword('abcdefgx', rec), false);
  assert.equal(await verifyPassword('abcdefgh', null), false);
});

test('événements : bind_failed puis bind_recovered quand le conflit disparaît (paires reconnues par incident-center)', async () => {
  const { rt, instance, events, freePort } = await setup({ files: SITE });
  const port = await freePort();
  await rt.sync(await instance({ hosts: 'a.test', httpPort: port }, 'a'));
  const b = await instance({ hosts: 'a.test', httpPort: port }, 'b');
  assert.equal((await rt.sync(b)).status, 'down');
  assert.ok(events.some((e) => e.type === 'web-server.bind_failed' && e.payload.code === 'HOST_CONFLICT'));
  assert.equal(events.filter((e) => e.type === 'web-server.bind_failed').length, 1, 'une seule émission tant que le conflit dure');
  await rt.sync(b);
  assert.equal(events.filter((e) => e.type === 'web-server.bind_failed').length, 1);
  await rt.release('a');
  await rt.sync({ ...b, config: { ...b.config } });
  assert.ok(events.some((e) => e.type === 'web-server.bind_recovered'), 'rétablissement signalé');
  assert.equal((await get(port, '/', { host: 'a.test' })).status, 200);
});
