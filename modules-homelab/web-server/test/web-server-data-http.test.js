// web-server : balises <ol-data> et API REST de bout en bout (vrais sockets 127.0.0.1, connecteurs de base de données simulés).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createListenerManager } from '../../../core/backend/src/listeners/index.js';
import { createStorageService } from '../../../core/backend/src/storage/service.js';
import { createMemoryAccessRepo } from '../../../core/backend/src/storage/access.js';
import { createScopedDb } from '../../../core/backend/src/module-loader/scoped-db.js';
import { createRuntime } from '../backend/runtime.js';
import { hashPassword } from '../backend/auth.js';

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
const TABLES = [{ name: 'orders', columns: ['id', 'status', 'note'], key: 'id' }];

async function setup(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-webdata-'));
  for (const [p, content] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), content); }
  const registry = new Map([['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM_MANIFEST }]]);
  const all = [{ id: 'src', name: 'Docs', enabled: true, satelliteId: null, config: { transport: 'local', basePath: dir, serveAccess: 'read' } }];
  const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: null }) };
  const storage = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
  const listeners = createListenerManager({ log: { warn() {} }, policy: { minPort: 1, denyPorts: [] } });
  const events = []; const calls = []; const enc = new Map();
  let rows = [];
  const pg = {
    async withPool(target, fn) {
      return fn({
        readOnlyQuery: async (text, o) => { calls.push({ text, values: o.values, ro: true, target }); return { rows }; },
        query: async (text, values) => { calls.push({ text, values, ro: false, target }); return { rows: [{ id: 7, status: 'new', note: null }] }; },
      });
    },
    async ping() { return { ok: true }; },
  };
  const ctx = {
    moduleId: 'web-server', logger: { warn() {} }, db: createScopedDb(fakeDb(), 'web-server'), storage, listeners: listeners.forModule('web-server'),
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) },
    crypto: { encrypt: (v, aad) => { const k = `${enc.size}`; enc.set(k, [v, aad]); return { ref: k }; }, decrypt: (p) => enc.get(p.ref)[0] },
    getInstanceAlertThreshold: async () => null,
    databases: {
      list: async () => [{ sourceModule: 'postgres-manager', sourceInstanceId: 'db1', name: 'PG', engine: 'postgres', host: 'h', port: 5432 }],
      resolve: async () => ({ engine: 'postgres', name: 'PG', host: 'db.internal', port: 5432, username: 'u', password: 'TOPSECRET', sslMode: 'prefer' }),
    },
    connectors: { pg },
  };
  const rt = createRuntime(); rt.init(ctx);
  cleanups.push(async () => { await listeners.closeAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
  const instance = async (config) => ({ id: 's1', name: 's1', satelliteId: null, config: { source: 'file-manager:src', bindAddress: '127.0.0.1', hosts: 'site.test', httpPort: await freePort(), ...config } });
  return { rt, ctx, events, calls, instance, setRows: (r) => { rows = r; } };
}

const req = (port, p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: 'site.test', ...headers }, agent: false }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
  });
  r.on('error', reject); r.end(body);
});
const basic = (u, p) => ({ authorization: `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}` });
const DBS = JSON.stringify([{ alias: 'main', dbInstanceId: 'db1', database: 'shop', tables: TABLES, maxRows: 50 }]);
const API_DB = JSON.stringify({ dbInstanceId: 'db1', database: 'shop', tables: TABLES, maxRows: 50 });
const ENDPOINTS = JSON.stringify([
  { id: 'list', method: 'GET', op: 'list', path: '/orders', table: 'orders', order: '-id', maxLimit: 50 },
  { id: 'one', method: 'GET', op: 'get', path: '/orders/:id', table: 'orders', where: 'id = :path.id' },
  { id: 'add', method: 'POST', op: 'insert', path: '/orders', table: 'orders', body: ['status', 'note'] },
  { id: 'del', method: 'DELETE', op: 'delete', path: '/orders/:id', table: 'orders', where: 'id = :path.id' },
]);

test('balise <ol-data> : requête paramétrée, offset/limit, JSON inerte et page jamais mise en cache', async () => {
  const { rt, instance, calls, setRows } = await setup({
    'index.html': '<html><body><ol-data table="orders" where="status = :q.s AND note <> \'x>y\'" fields="id,status" order="-id" offset="100" limit="20" var="orders" default.s="open" /><p>fin</p></body></html>',
    'plain.html': '<p>sans balise</p>',
  });
  const st = await rt.apply(await instance({ tplEnabled: true, dataDatabases: DBS }));
  assert.deepEqual(st.errors, []);
  const port = st.cfg.httpPort;
  setRows([{ id: 1, status: 'open' }, { id: 2, status: '</script><b>x' }]);
  const r = await req(port, '/?s=paid');
  assert.equal(r.status, 200);
  assert.match(r.body, /<script type="application\/json" id="orders">\[\{"id":1,"status":"open"\},\{"id":2,"status":"\\u003c\/script\\u003e\\u003cb\\u003ex"\}\]<\/script><p>fin<\/p>/);
  assert.equal(r.headers['cache-control'], 'private, no-store');
  assert.equal(r.headers.etag, undefined);
  const c = calls.at(-1);
  assert.equal(c.ro, true);
  assert.equal(c.text, 'SELECT "id", "status" FROM "orders" WHERE ("status" = $1 AND "note" <> $2) ORDER BY "id" DESC LIMIT 20 OFFSET 100');
  assert.deepEqual(c.values, ['paid', 'x>y']);
  assert.equal(c.target.database, 'shop');
  await req(port, '/'); // défaut : status = open
  assert.deepEqual(calls.at(-1).values, ['open', 'x>y']);
  const hostile = await req(port, `/?s=${encodeURIComponent("' OR 1=1 --")}`);
  assert.deepEqual(calls.at(-1).values, ["' OR 1=1 --", 'x>y']);
  assert.ok(!hostile.body.includes('TOPSECRET') && !hostile.body.includes('db.internal'));
  const plain = await req(port, '/plain.html');
  assert.equal(plain.body, '<p>sans balise</p>');
});

test('balise : table hors liste, source inconnue, param manquant → bloc d\'erreur générique', async () => {
  const { rt, instance, calls } = await setup({
    'a.html': '<ol-data table="users" var="u" />|<ol-data table="orders" source="nope" var="v" />|<ol-data table="orders" where="id = :q.id" var="w" />|<ol-data table="orders" fields="password" var="x" />',
  });
  const st = await rt.apply(await instance({ tplEnabled: true, dataDatabases: DBS }));
  const r = await req(st.cfg.httpPort, '/a.html');
  const errs = [...r.body.matchAll(/id="(\w+)" data-error="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(errs, ['u:TABLE_FORBIDDEN', 'v:SOURCE_UNKNOWN', 'w:PARAM_MISSING', 'x:COLUMN_FORBIDDEN']);
  assert.equal(calls.length, 0, 'aucune requête SQL pour une balise invalide');
});

test('API : refusée sans authentification ; auth obligatoire ; lecture, écriture, CSRF, documentation', async () => {
  const noAuth = await setup({ 'index.html': 'ok' });
  const bad = await noAuth.rt.apply(await noAuth.instance({ apiEnabled: true, apiDatabase: API_DB, apiEndpoints: ENDPOINTS }));
  assert.ok(bad.errors.includes('API_REQUIRES_AUTH'));

  const { rt, ctx, instance, calls, setRows, events } = await setup({ 'index.html': 'ok' });
  const st = await rt.apply(await instance({ authBasic: true, apiEnabled: true, apiDocs: true, apiDatabase: API_DB, apiEndpoints: ENDPOINTS }));
  assert.deepEqual(st.errors, []);
  const { salt, hash } = await hashPassword('s3cret-pass');
  await ctx.db.forInstance('s1').collection('users').insertOne({ name: 'bob', salt, hash, enabled: true });
  const port = st.cfg.httpPort;
  const A = basic('bob', 's3cret-pass');
  assert.equal((await req(port, '/api/orders')).status, 401);
  assert.equal((await req(port, '/api/orders', { headers: basic('bob', 'wrong') })).status, 401);
  setRows([{ id: 1, status: 'new', note: null }]);
  const list = await req(port, '/api/orders?offset=100&limit=20', { headers: A });
  assert.equal(list.status, 200);
  assert.deepEqual(JSON.parse(list.body), { data: [{ id: 1, status: 'new', note: null }], meta: { offset: 100, limit: 20, count: 1 } });
  assert.match(calls.at(-1).text, /ORDER BY "id" DESC LIMIT 20 OFFSET 100$/);
  assert.equal((await req(port, '/api/orders?limit=9999', { headers: A })).status, 400);
  setRows([]);
  assert.equal((await req(port, '/api/orders/42', { headers: A })).status, 404);
  assert.deepEqual(calls.at(-1).values, ['42']);
  // écriture : JSON + en-tête anti-CSRF requis
  const json = { 'content-type': 'application/json', ...A };
  assert.equal((await req(port, '/api/orders', { method: 'POST', headers: json, body: '{"status":"new"}' })).status, 403, 'CSRF');
  assert.equal((await req(port, '/api/orders', { method: 'POST', headers: { ...A, 'x-requested-with': 'x' }, body: '{"status":"new"}' })).status, 415);
  const csrf = { ...json, 'x-requested-with': 'test' };
  assert.equal((await req(port, '/api/orders', { method: 'POST', headers: csrf, body: '{"id":9}' })).status, 400, 'champ hors liste');
  assert.equal((await req(port, '/api/orders', { method: 'POST', headers: csrf, body: '{"status":{"$ne":1}}' })).status, 400);
  const ins = await req(port, '/api/orders', { method: 'POST', headers: csrf, body: '{"status":"new"}' });
  assert.equal(ins.status, 201);
  assert.equal(calls.at(-1).ro, false);
  assert.ok(events.some((e) => e.type === 'web-server.api_write' && e.payload.op === 'insert'));
  assert.ok(!JSON.stringify(events).includes('TOPSECRET'));
  assert.equal((await req(port, '/api/orders', { method: 'PUT', headers: csrf, body: '{}' })).status, 405);
  assert.equal((await req(port, '/api/nope', { headers: A })).status, 404);
  assert.equal((await req(port, '/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'x' }, body: '{}' })).status, 401);
  // documentation
  const spec = JSON.parse((await req(port, '/api/openapi.json', { headers: A })).body);
  assert.equal(spec.openapi, '3.1.0');
  assert.ok(spec.paths['/api/orders'].get && spec.paths['/api/orders/{id}'].delete);
  assert.ok(!JSON.stringify(spec).includes('db.internal') && !JSON.stringify(spec).includes('TOPSECRET'));
  assert.equal((await req(port, '/api/openapi.json')).status, 401, 'documentation jamais publique');
  const page = await req(port, '/api/docs', { headers: A });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /script-src 'self'/);
  assert.equal((await req(port, '/api/docs/swagger-ui-bundle.js', { headers: A })).status, 200);
  // les chemins publics ne peuvent pas exempter l'API
  assert.equal((await req(port, '/api/orders')).status, 401);
});

test('API : publicGlobs n\'ouvre jamais l\'API ; update/delete sans clé épinglée refusés à la configuration', async () => {
  const { rt, instance } = await setup({ 'index.html': 'ok' });
  const st = await rt.apply(await instance({ authBasic: true, publicGlobs: '**', apiEnabled: true, apiDatabase: API_DB, apiEndpoints: ENDPOINTS }));
  assert.equal((await req(st.cfg.httpPort, '/api/orders')).status, 401);
  assert.equal((await req(st.cfg.httpPort, '/')).status, 200);
  const bad = JSON.stringify([{ id: 'u', method: 'PUT', op: 'update', path: '/orders/:id', table: 'orders', where: 'id > :path.id', body: ['status'] }]);
  const st2 = await rt.apply(await instance({ authBasic: true, apiEnabled: true, apiDatabase: API_DB, apiEndpoints: bad }));
  assert.ok(st2.errors.includes('API_ENDPOINTS'));
});
