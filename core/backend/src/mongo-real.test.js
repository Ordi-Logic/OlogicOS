// Tests d'intégration contre un VRAI MongoDB. Ignorés sans TEST_MONGO_URI.
//   TEST_MONGO_URI=mongodb://hôte:27017 node --test src/mongo-real.test.js
// Chaque exécution crée une base jetable « ologicos_test_<aléa> » et la supprime ensuite ; aucune autre base n'est touchée.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createWriteBuffer } from './module-loader/write-buffer.js';
import { createScopedDb } from './module-loader/scoped-db.js';
import { createLoadSimulator } from './system/load-sim.js';
import { createLimiter } from './events/limiter.js';
import { initDb } from './config/db-init.js';
import { createLicenseRepo } from './repos/license.js';
import { createVaultRepo } from './vault/repo.js';

const URI = process.env.TEST_MONGO_URI;
const opts = { skip: URI ? false : 'TEST_MONGO_URI non défini' };
const DB = `ologicos_test_${randomBytes(5).toString('hex')}`;
const SECRET = 'PLAINTEXT-SECRET-9f3a';
const ROOT = 'root-key-0123456789-abcdefghij';
const ADMIN = { email: 'admin@real.io', password: 'correct-horse-battery' };

const manifest = {
  id: 'store', version: '1.0.0', apiVersion: 1, name: 'store', category: 'server',
  instanceConfig: { schema: [{ key: 'host', type: 'string', required: true }, { key: 'token', type: 'secret', required: true }] },
  jobs: [{ id: 'tick', handler: 'tick', defaultInterval: '1h' }],
  events: ['store.alert'],
  alertDefinitions: [{ eventKey: 'store.alert', label: { fr: 'Alerte', en: 'Alert' }, description: { fr: 'Test', en: 'Test' }, defaultThreshold: { value: 80, unit: '%', min: 50, max: 99 } }],
  collections: [{ name: 'items', timeField: 'ts', ttlDays: 2 }],
  mcp: { tools: [
    { name: 'store_peek', description: 'secret reçu ?', handler: 'peek', readOnly: true },
    { name: 'store_put', description: 'écrit en base', handler: 'put', readOnly: true, inputSchema: { type: 'object', properties: { v: { type: 'string' } }, required: ['v'], additionalProperties: false } },
    { name: 'store_count', description: 'compte', handler: 'count', readOnly: true },
  ] },
};
const code = `
export async function register(ctx) {
  return {
    jobs: { tick: async (i, c) => { c.events.emit('store.alert', { n: 1 }, { instanceId: i.id, severity: 'warning' }); return { status: 'ok' }; } },
    mcp: {
      peek: async (a, c) => ({ ok: c.instance.config.token === '${SECRET}' }),
      put: async (a, c) => { await c.db.forInstance(c.instance.id).collection('items').insertOne({ v: a.v }); return { ok: true }; },
      count: async (a, c) => ({ n: await c.db.forInstance(c.instance.id).collection('items').countDocuments({}) }),
    },
  };
}`;

let dir; let raw; let rawDb;
before(async () => {
  if (!URI) return;
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-real-'));
  await mkdir(path.join(dir, 'store', 'backend'), { recursive: true });
  await writeFile(path.join(dir, 'store', 'module.json'), JSON.stringify(manifest));
  await writeFile(path.join(dir, 'store', 'backend', 'index.js'), code);
  raw = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
  await raw.connect();
  rawDb = raw.db(DB);
});
after(async () => {
  if (!URI) return;
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/); // garde-fou : on ne supprime jamais qu'une base de test
  await raw.db(DB).dropDatabase();
  await raw.close();
  await rm(dir, { recursive: true, force: true });
});

const servers = [];
test('licence et coffre : date observée avancée sans réécrire la clé ; restauration d\'une entrée acceptée par le validateur', opts, async () => {
  const client = new MongoClient(URI); await client.connect();
  const db = client.db(DB);
  try {
    await initDb(db, { info() {}, warn() {} });
    const license = createLicenseRepo(db);
    await license.touch(5);
    assert.equal(await license.get(), null, 'aucune licence créée');
    await license.save({ key: 'k', lastSeenAt: 10 });
    await license.touch(20); await license.touch(15);
    const doc = await license.get();
    assert.deepEqual([doc.key, doc.lastSeenAt], ['k', 20]);
    await license.clear();

    const vault = createVaultRepo(db);
    const entry = { id: 'rollback', label: 'a', type: 'username_password', encryptedPayload: { dek: {}, data: {} }, accessControl: {}, createdAt: new Date() };
    await vault.insert({ ...entry });
    // Restauration d'une entrée ancienne : les champs qu'elle n'avait pas reviennent à `null`.
    const restored = await vault.update('rollback', { label: 'a', visibility: null, hasTotp: null, usernamePreview: null, ownerId: null });
    assert.equal(restored.label, 'a');
    await vault.delete('rollback');
  } finally { await client.close(); }
});

test('arrêt : la base est fermée après les services qui écrivent dedans', opts, async () => {
  const config = loadConfig({ MONGO_URI: URI, MONGO_DB: DB, JWT_SECRET: 'j'.repeat(40), MASTER_ENCRYPTION_KEY: 'ab'.repeat(32), LOG_LEVEL: 'silent', MODULES_DIR: dir, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: true, config });
  await app.ready();
  const order = [];
  const closeConnectors = app.modules.connectors.close;
  app.modules.connectors.close = async () => { order.push('connecteurs'); await closeConnectors(); };
  const closeClient = MongoClient.prototype.close;
  MongoClient.prototype.close = function close(...args) { order.push('mongo'); return closeClient.apply(this, args); };
  try { await app.close(); } finally { MongoClient.prototype.close = closeClient; }
  assert.deepEqual(order, ['connecteurs', 'mongo']);
});

async function boot(keyEnv = { MASTER_ENCRYPTION_KEY: 'ab'.repeat(32) }) {
  const config = loadConfig({
    MONGO_URI: URI, MONGO_DB: DB, JWT_SECRET: 'j'.repeat(40), ...keyEnv, LOG_LEVEL: 'silent',
    MODULES_DIR: dir, MCP_API_KEY: ROOT, ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, SCHEDULER_ENABLED: 'false',
  });
  const app = await buildServer({ withDb: true, config });
  await app.listen({ host: '127.0.0.1', port: 0 });
  servers.push(app);
  const url = `http://127.0.0.1:${app.server.address().port}`;
  return { app, url };
}
const login = async (app) => {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: ADMIN });
  assert.equal(r.statusCode, 200, r.body);
  return { token: r.json().accessToken, cookie: r.cookies.find((c) => c.name === 'ologicos_refresh') };
};
const mcpClient = async (url, key = ROOT) => {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return c;
};
const out = (r) => JSON.parse(r.content[0].text);
const ctx = {};

test('démarrage réel : collections, validateurs, index (dont TTL), admin amorcé', opts, async () => {
  const { app } = await boot();
  ctx.app = app;
  const names = (await rawDb.listCollections().toArray()).map((c) => c.name);
  for (const n of ['users', 'refresh_tokens', 'module_instances', 'scheduled_jobs', 'system_events', 'api_keys', 'module_definitions']) assert.ok(names.includes(n), n);
  const idx = await rawDb.collection('users').indexes();
  assert.ok(idx.find((i) => i.key.email && i.unique));
  const ttl = (await rawDb.collection('system_events').indexes()).find((i) => i.name === 'ts_ttl');
  assert.equal(ttl.expireAfterSeconds, 30 * 86400);
  assert.equal(await rawDb.collection('users').countDocuments(), 1);
  const u = await rawDb.collection('users').findOne({});
  assert.match(u.passwordHash, /^\$argon2id\$/);
  assert.equal((await app.inject({ url: '/api/health' })).json().db, 'up');
  const defs = await rawDb.collection('module_definitions').findOne({ moduleId: 'store' });
  assert.equal(defs.status, 'loaded');
});

test('collections de module : index (instanceId, ts) + TTL créés par le cœur, durée modifiable (collMod)', opts, async () => {
  const col = rawDb.collection('mod_store_items');
  const find = async () => Object.fromEntries((await col.indexes()).map((i) => [i.name, i]));
  let idx = await find();
  assert.deepEqual(idx['instanceId_1_ts_-1'].key, { instanceId: 1, ts: -1 });
  assert.equal(idx.ts_ttl.expireAfterSeconds, 2 * 86400);
  // Idempotent, et un changement de durée passe par collMod (createIndex seul échouerait).
  const { ensureCollectionIndexes } = await import('./module-loader/indexes.js');
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  await ensureCollectionIndexes(rawDb, { id: 'store', collections: [{ name: 'items', ttlDays: 5 }] }, { log: { warn: (o) => assert.fail(JSON.stringify(o)) } });
  idx = await find();
  assert.equal(idx.ts_ttl.expireAfterSeconds, 5 * 86400);
  assert.equal(Object.keys(idx).filter((n) => n.startsWith('instanceId')).length, 1);
  // Le TTL purge réellement (le moniteur TTL de Mongo passe toutes les 60 s : on vérifie seulement la définition).
});

test('la base refuse un document invalide même hors de l’application ($jsonSchema)', opts, async () => {
  await assert.rejects(rawDb.collection('users').insertOne({ email: 'x@y.z', passwordHash: 'h', role: 'root', tokenVersion: 0, createdAt: new Date() }), (e) => e.code === 121);
  await assert.rejects(rawDb.collection('users').insertOne({ email: 'admin@real.io', passwordHash: 'h', role: 'admin', tokenVersion: 0, createdAt: new Date() }), (e) => e.code === 11000); // email unique
});

test('licence : le dépôt écrit dans system_settings malgré le validateur ($jsonSchema exige `rev`), relecture et retrait', opts, async () => {
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  const { initDb } = await import('./config/db-init.js');
  const { createLicenseRepo } = await import('./repos/license.js');
  await initDb(rawDb, { info() {}, warn() {}, error() {} }, { eventsTtlDays: 7 });
  const repo = createLicenseRepo(rawDb);
  await assert.rejects(rawDb.collection('system_settings').insertOne({ _id: 'sans-rev', key: 'x' }), (e) => e.code === 121); // le validateur est bien actif
  await repo.save({ key: 'OLOGIC-V1.a.b', activatedAt: new Date(), activatedBy: null, lastSeenAt: Date.now() });
  await repo.save({ key: 'OLOGIC-V1.c.d', activatedAt: new Date(), activatedBy: 'u1', lastSeenAt: Date.now() }); // remplacement
  assert.equal((await repo.get()).key, 'OLOGIC-V1.c.d');
  await repo.clear();
  assert.equal(await repo.get(), null);
});

test('identité d’instance : un seul identifiant malgré des appels concurrents, résultat d’annonce accepté par le validateur', opts, async () => {
  const { createInstanceIdentityRepo } = await import('./repos/instance-identity.js');
  const repo = createInstanceIdentityRepo(rawDb);
  const docs = await Promise.all([repo.ensure(), repo.ensure(), repo.ensure()]);
  assert.equal(new Set(docs.map((d) => d.instanceId)).size, 1);
  await repo.saveResult({ lastCheckinAt: new Date(), lastResult: 'OK' });
  const after = await repo.ensure();
  assert.equal(after.instanceId, docs[0].instanceId);
  assert.equal(after.lastResult, 'OK');
});

test('refresh : rotation, usage unique, et une seule réussite en cas de course', opts, async () => {
  const { app } = ctx;
  const { cookie } = await login(app);
  const refresh = (c) => app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { ologicos_refresh: c.value } });
  const results = await Promise.all([refresh(cookie), refresh(cookie), refresh(cookie), refresh(cookie)]);
  assert.equal(results.filter((r) => r.statusCode === 200).length, 1, results.map((r) => r.statusCode).join(','));
  const next = results.find((r) => r.statusCode === 200).cookies.find((c) => c.name === 'ologicos_refresh');
  assert.notEqual(next.value, cookie.value);
  assert.equal((await refresh(cookie)).statusCode, 401); // l'ancien jeton est mort
  assert.equal((await refresh(next)).statusCode, 200);
  // Le jeton n'est jamais stocké en clair.
  const docs = await rawDb.collection('refresh_tokens').find({}).toArray();
  assert.ok(docs.length >= 1);
  assert.ok(docs.every((d) => d.tokenHash !== cookie.value && d.tokenHash !== next.value && !JSON.stringify(d).includes(cookie.value)));
});

test('instances : secret chiffré au repos, masqué en lecture, unicité du nom', opts, async () => {
  const { app } = ctx;
  const { token } = await login(app);
  const h = { authorization: `Bearer ${token}` };
  const r = await app.inject({ method: 'POST', url: '/api/instances', headers: h, payload: { moduleId: 'store', name: 'a', config: { host: 'h1', token: SECRET } } });
  assert.equal(r.statusCode, 201, r.body);
  ctx.a = r.json();
  assert.ok(!r.body.includes(SECRET));

  const doc = await rawDb.collection('module_instances').findOne({ name: 'a' });
  assert.ok(!JSON.stringify(doc).includes(SECRET), 'secret en clair dans MongoDB !');
  assert.deepEqual(Object.keys(doc.secrets.token).sort(), ['ct', 'iv', 'tag', 'v']);
  assert.equal(doc.config.token, undefined);

  const get = await app.inject({ url: `/api/instances/${ctx.a.id}`, headers: h });
  assert.ok(!get.body.includes(SECRET));
  assert.ok(get.body.includes('********'));
  assert.equal((await app.inject({ method: 'POST', url: '/api/instances', headers: h, payload: { moduleId: 'store', name: 'a', config: { host: 'h', token: 'x' } } })).statusCode, 409);
  ctx.h = h;
});

test('règles d\'alertes : persistées sur l\'instance (validateur $jsonSchema compris), relues, réinitialisées', opts, async () => {
  const { app, a, h } = { app: ctx.app, a: ctx.a, h: ctx.h };
  const url = `/api/instances/${a.id}/alert-policies`;
  const put = await app.inject({ method: 'PUT', url, headers: h, payload: { alertPolicies: { 'store.alert': { consecutiveCount: 3, thresholdOverride: 91, severityOverride: 'warning' } } } });
  assert.equal(put.statusCode, 200, put.body);
  const doc = await rawDb.collection('module_instances').findOne({ name: 'a' });
  assert.deepEqual(doc.alertPolicies['store.alert'], { consecutiveCount: 3, thresholdOverride: 91, severityOverride: 'warning' });
  assert.ok(doc.secrets.token, 'les secrets ne sont pas touchés');
  const view = (await app.inject({ url, headers: h })).json();
  assert.equal(view.effective[0].threshold, 91);
  assert.equal((await app.inject({ url: `/api/instances/${a.id}`, headers: h })).json().alertPolicies['store.alert'].consecutiveCount, 3);
  assert.equal((await app.inject({ method: 'PUT', url, headers: h, payload: { alertPolicies: { 'store.alert': { thresholdOverride: 5 } } } })).statusCode, 400);
  const exp = (await app.inject({ url: '/api/export', headers: h })).json();
  assert.equal(exp.instances.find((i) => i.name === 'a').alertPolicies['store.alert'].consecutiveCount, 3);
  assert.equal((await app.inject({ method: 'POST', url: `${url}/reset`, headers: h })).statusCode, 200);
  assert.deepEqual((await rawDb.collection('module_instances').findOne({ name: 'a' })).alertPolicies, {});
});

test('export : aucun secret (ni en clair, ni chiffré) dans le fichier exporté', opts, async () => {
  const r = await ctx.app.inject({ url: '/api/export', headers: ctx.h });
  assert.equal(r.statusCode, 200, r.body);
  const raw = await rawDb.collection('module_instances').findOne({ name: 'a' });
  assert.ok(!r.body.includes(SECRET));
  assert.ok(!r.body.includes(raw.secrets.token.ct), 'le chiffré ne doit pas sortir non plus');
  assert.equal(r.json().instances.find((i) => i.name === 'a').config.token, '********');
});

test('MCP : le handler reçoit le secret déchiffré, ctx.db est isolé par instance, suppression = purge', opts, async () => {
  const { app } = ctx; const { url } = ctx.srv ?? {};
  void url;
  const r2 = await app.inject({ method: 'POST', url: '/api/instances', headers: ctx.h, payload: { moduleId: 'store', name: 'b', config: { host: 'h2', token: SECRET } } });
  ctx.b = r2.json();
  const srvUrl = `http://127.0.0.1:${app.server.address().port}`;
  const c = await mcpClient(srvUrl);
  try {
    assert.equal(out(await c.callTool({ name: 'store_peek', arguments: { instanceId: ctx.a.id } })).ok, true);
    await c.callTool({ name: 'store_put', arguments: { instanceId: ctx.a.id, v: 'x' } });
    await c.callTool({ name: 'store_put', arguments: { instanceId: ctx.a.id, v: 'y' } });
    await c.callTool({ name: 'store_put', arguments: { instanceId: ctx.b.id, v: 'z' } });
    assert.equal(out(await c.callTool({ name: 'store_count', arguments: { instanceId: ctx.a.id } })).n, 2);
    assert.equal(out(await c.callTool({ name: 'store_count', arguments: { instanceId: ctx.b.id } })).n, 1);
    const stored = await rawDb.collection('mod_store_items').find({}).toArray();
    assert.ok(stored.every((d) => typeof d.instanceId === 'string'));
  } finally { await c.close(); }
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/instances/${ctx.b.id}`, headers: ctx.h })).statusCode, 200);
  assert.equal(await rawDb.collection('mod_store_items').countDocuments({ instanceId: ctx.b.id }), 0);
  assert.equal(await rawDb.collection('mod_store_items').countDocuments({ instanceId: ctx.a.id }), 2); // l'autre instance est intacte
});

test('événements persistés, filtrés et acquittables', opts, async () => {
  const { app } = ctx;
  const entry = app.modules.registry.get('store');
  const inst = await app.modules.service.getDecrypted(ctx.a.id);
  await entry.handlers.jobs.tick(inst, entry.ctx);
  await new Promise((r) => setTimeout(r, 200));
  const list = (await app.inject({ url: '/api/events?severity=warning', headers: ctx.h })).json();
  const ev = list.find((e) => e.type === 'store.alert');
  assert.ok(ev, JSON.stringify(list).slice(0, 200));
  const ack = await app.inject({ method: 'POST', url: `/api/events/${ev._id}/ack`, headers: ctx.h });
  assert.equal(ack.statusCode, 200, ack.body);
  assert.equal((await rawDb.collection('system_events').findOne({ type: 'store.alert' })).ack, true);
});

test('préférences utilisateur persistées (PATCH /api/auth/me)', opts, async () => {
  const { app } = ctx;
  const layout = [{ id: 'w1', moduleId: 'store', mode: 'aggregate', x: 0, y: 0, w: 4, h: 3 }];
  const r = await app.inject({ method: 'PATCH', url: '/api/auth/me', headers: ctx.h, payload: { locale: 'en', theme: 'ologicos-light', desktopLayout: layout } });
  assert.equal(r.statusCode, 200, r.body);
  const u = await rawDb.collection('users').findOne({ email: ADMIN.email });
  assert.equal(u.locale, 'en');
  assert.equal(u.theme, 'ologicos-light');
  assert.ok(JSON.stringify(u.desktopLayout).includes('"w1"'));
});

test('utilisateurs & paramètres système : validateurs, migration, secrets chiffrés au repos, TTL à chaud, audit', opts, async () => {
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  const { app } = ctx;
  const { token } = await login(app);
  const h = { authorization: `Bearer ${token}` };
  const api = (method, url, payload) => app.inject({ method, url, payload, headers: h });

  // Validateur $jsonSchema + index partiel unique sur username
  await assert.rejects(rawDb.collection('users').insertOne({ email: 'bad@real.io', passwordHash: 'h', role: 'viewer', tokenVersion: 0, createdAt: new Date(), isActive: 'oui' }), (e) => e.code === 121);
  const uidx = (await rawDb.collection('users').indexes()).find((i) => i.name === 'username_unique');
  assert.ok(uidx?.unique && uidx.partialFilterExpression);
  for (const n of ['system_settings', 'audit_logs']) assert.ok((await rawDb.listCollections({ name: n }).toArray()).length, n);

  // Migration : un compte « ancien » sans les nouveaux champs est complété (idempotent)
  await rawDb.collection('users').insertOne({ email: 'legacy@real.io', passwordHash: 'h', role: 'viewer', tokenVersion: 0, createdAt: new Date() });
  const { createUsersRepo } = await import('./repos/users.js');
  await createUsersRepo(rawDb).backfill(); await createUsersRepo(rawDb).backfill();
  const legacy = await rawDb.collection('users').findOne({ email: 'legacy@real.io' });
  assert.equal(legacy.isActive, true); assert.equal(legacy.allowedModules, '*'); assert.equal(legacy.displayName, 'legacy');

  // CRUD réel + anti-verrouillage
  const created = await api('POST', '/api/system/users', { email: 'Op@Real.io', password: 'operator-pass-1', role: 'operator', allowedModules: ['store'], displayName: 'Op' });
  assert.equal(created.statusCode, 201, created.body);
  assert.ok(!created.body.includes('argon2'));
  assert.equal((await api('POST', '/api/system/users', { email: 'op@real.io', password: 'operator-pass-1', role: 'viewer' })).statusCode, 409);
  const admin = (await api('GET', '/api/system/users')).json().find((u) => u.email === ADMIN.email);
  assert.equal((await api('DELETE', `/api/system/users/${admin.id}`)).statusCode, 409);
  assert.equal((await api('PATCH', `/api/system/users/${admin.id}`, { role: 'viewer' })).statusCode, 409);
  const opLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'op@real.io', password: 'operator-pass-1' } });
  assert.equal(opLogin.statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/system/users', headers: { authorization: `Bearer ${opLogin.json().accessToken}` } })).statusCode, 403);

  // Paramètres : persistés, URL de notification chiffrée au repos, rétention appliquée aux index TTL sans redémarrage
  const hook = 'https://hooks.example.test/webhook/TOP-SECRET-HOOK';
  const r = await api('PATCH', '/api/system/settings', { general: { eventsRetentionDays: 10, metricsRetentionDays: 3 }, security: { auditRetentionDays: 20 }, notifications: { enabled: true, channel: 'discord', url: hook } });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(!r.body.includes('TOP-SECRET-HOOK'));
  const stored = await rawDb.collection('system_settings').findOne({ _id: 'global' });
  assert.ok(!JSON.stringify(stored).includes('TOP-SECRET-HOOK'));
  assert.ok(stored.secrets.notificationUrl.ct && stored.secrets.notificationUrl.iv && stored.secrets.notificationUrl.tag);
  assert.equal(stored.values.general.eventsRetentionDays, 10);
  const ttlOf = async (col, name) => (await rawDb.collection(col).indexes()).find((i) => i.name === name)?.expireAfterSeconds;
  assert.equal(await ttlOf('system_events', 'ts_ttl'), 10 * 86400);
  assert.equal(await ttlOf('audit_logs', 'audit_ttl'), 20 * 86400);

  // Audit : connexions et actions sensibles consignées, sans aucun secret
  const audits = await rawDb.collection('audit_logs').find({}).toArray();
  const actions = new Set(audits.map((a) => a.action));
  for (const a of ['auth.login.success', 'users.create', 'settings.update']) assert.ok(actions.has(a), a);
  assert.ok(!JSON.stringify(audits).match(/TOP-SECRET-HOOK|operator-pass-1|argon2/));
  const listed = (await api('GET', '/api/system/audit?action=users')).json();
  assert.ok(listed.length >= 1 && listed.every((a) => a.action.startsWith('users')));
  const stats = (await api('GET', '/api/system/db-stats')).json();
  assert.equal(stats.available, true); assert.ok(stats.collections.some((c) => c.name === 'users'));
});

test('clés MCP : hachées au repos, utilisables, puis révoquées', opts, async () => {
  const { app } = ctx;
  const created = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: ctx.h, payload: { name: 'ci', modules: ['store'] } })).json();
  assert.match(created.key, /^jmcp_/);
  const doc = await rawDb.collection('api_keys').findOne({ name: 'ci' });
  assert.ok(!JSON.stringify(doc).includes(created.key));
  assert.equal(doc.keyHash.length, 64);
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const c = await mcpClient(url, created.key);
  assert.ok((await c.listTools()).tools.some((t) => t.name === 'store_peek'));
  await c.close();
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/mcp-keys/${created.id}`, headers: ctx.h })).statusCode, 200);
  await assert.rejects(mcpClient(url, created.key));
});

test('redémarrage : instances, secrets et historique survivent', opts, async () => {
  await ctx.app.close(); servers.pop();
  const { app, url } = await boot();
  ctx.app = app;
  assert.equal(await rawDb.collection('users').countDocuments({ email: ADMIN.email }), 1); // pas de second admin amorcé
  assert.equal(await rawDb.collection('users').countDocuments({ role: 'admin' }), 1);
  const c = await mcpClient(url);
  try { assert.equal(out(await c.callTool({ name: 'store_peek', arguments: { instanceId: ctx.a.id } })).ok, true); } finally { await c.close(); }
  await app.close(); servers.pop();
});

test('npm run crypto:rotate : simulation, rotation réelle, puis démarrage avec la seule nouvelle clé', opts, async () => {
  const script = fileURLToPath(new URL('../scripts/crypto-rotate.js', import.meta.url));
  const NEW = 'cd'.repeat(32);
  const env = { PATH: process.env.PATH, MONGO_URI: URI, MONGO_DB: DB, MASTER_ENCRYPTION_KEY: NEW, MASTER_ENCRYPTION_KEY_ID: 'k2', OLD_ENCRYPTION_KEYS: `k1:${'ab'.repeat(32)}` };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: 30000 });

  const before = await rawDb.collection('module_instances').findOne({ name: 'a' });
  assert.equal(before.secrets.token.v, 'k1');

  const dry = run('--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /simulation/);
  assert.equal((await rawDb.collection('module_instances').findOne({ name: 'a' })).secrets.token.v, 'k1'); // rien n'a été écrit

  const real = run();
  assert.equal(real.status, 0, real.stderr + real.stdout);
  assert.match(real.stdout, /rechiffrés : 1/);
  assert.ok(!(real.stdout + real.stderr).includes(SECRET));
  const after = await rawDb.collection('module_instances').findOne({ name: 'a' });
  assert.equal(after.secrets.token.v, 'k2');
  assert.notEqual(after.secrets.token.ct, before.secrets.token.ct);
  assert.match(run().stdout, /rechiffrés : 0 · déjà à jour : 1/);

  // L'ancienne clé n'est plus nécessaire : le serveur démarre avec la seule nouvelle clé et lit le secret.
  const { app, url } = await boot({ MASTER_ENCRYPTION_KEY: NEW, MASTER_ENCRYPTION_KEY_ID: 'k2' });
  const c = await mcpClient(url);
  try { assert.equal(out(await c.callTool({ name: 'store_peek', arguments: { instanceId: ctx.a.id } })).ok, true); } finally { await c.close(); }
  await app.close(); servers.pop();
  // Et avec l'ancienne clé seule, le secret n'est plus lisible (preuve que la rotation a bien eu lieu).
  const { app: a2, url: u2 } = await boot();
  const c2 = await mcpClient(u2);
  try { assert.equal((await c2.callTool({ name: 'store_peek', arguments: { instanceId: ctx.a.id } })).isError, true); } finally { await c2.close(); }
  await a2.close(); servers.pop();
});

test('tampon d\'écriture : insertMany groupé réel, instanceId imposé, lecture après flush, flush final', opts, async () => {
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  const db = raw.db(DB);
  const buffer = createWriteBuffer({ flushMs: 60_000, maxDocs: 50 });
  const col = createScopedDb(db, 'store', { buffer, buffered: new Set(['bulk']) }).forInstance('inst-1').collection('bulk');
  const physical = db.collection('mod_store_bulk');
  for (let i = 0; i < 120; i++) await col.insertOne({ ts: new Date(), i });
  // Les deux flushs à 50 documents partent sans attendre l'échéance de 60 s (latence réseau variable : attente active, 5 s max).
  for (let t = 0; t < 50 && await physical.countDocuments({}) < 100; t++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(await physical.countDocuments({}) >= 100, 'deux lots de 50 écrits sans attendre l\'échéance');
  assert.equal(await col.countDocuments({}), 120, 'lecture : le tampon est vidé d\'abord');
  const one = await col.findOne({ i: 119 });
  assert.equal(one.instanceId, 'inst-1');
  await col.insertOne({ ts: new Date(), i: 999 });
  const rows = await col.find({ i: 999 }).toArray(); assert.equal(rows.length, 1);
  await col.insertOne({ ts: new Date(), i: 1000 });
  await buffer.stop();
  assert.equal(await physical.countDocuments({ i: 1000 }), 1, 'flush final à l\'arrêt');
  await createScopedDb(db, 'store').purgeInstance('inst-1');
  assert.equal(await physical.countDocuments({ instanceId: 'inst-1' }), 0);
});

test('simulateur de charge : écrit via le tampon dans system_loadsim (TTL 1 h) puis purge tout', opts, async () => {
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  const db = raw.db(DB);
  const limiter = createLimiter({ maxGlobal: 12 });
  const sim = createLoadSimulator({
    scheduler: { runVirtual: (h, p, fn) => limiter.run(h, fn, { protocol: p }) }, bus: { emit: () => {} }, db, latency: () => 1,
    limits: { minInstances: 10, maxInstances: 500, minDurationSec: 1, maxDurationSec: 120, minIntervalSec: 1, maxIntervalSec: 120 },
  });
  await sim.start({ instances: 30, durationSec: 2, intervalSec: 1 });
  await new Promise((r) => setTimeout(r, 1200));
  await sim.stop();
  const idx = await db.collection('system_loadsim').indexes();
  assert.equal(idx.find((i) => i.name === 'ts_ttl')?.expireAfterSeconds, 3600);
  assert.equal(await db.collection('system_loadsim').countDocuments({}), 0, 'données de simulation purgées à la fin');
});
