// Satellites, phase 2 : jobs exécutés sur le satellite, base par procuration, événements relayés, garde-fous.
import { overridePublicKeyForTests } from '../licensing/publicKey.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, cpSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../licensing/format.js';
import { randomBytes } from 'node:crypto';
import { createSatellite } from '../satellite/runtime.js';
import { io as ioClient } from 'socket.io-client';
import { moduleDir } from '../test-module-paths.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
overridePublicKeyForTests(publicKey.export({ type: 'spki', format: 'pem' }));
const mint = (tier) => {
  const now = Date.now();
  const b = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'T', tier, maxInstances: 25, features: ['satellites'],
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 86_400_000).toISOString(), supportUntil: null }));
  return `${KEY_PREFIX}.${b}.${b64urlEncode(sign(null, signingInput(b), privateKey))}`;
};

/** Mongo minimal en mémoire (égalité simple) : suffit à observer ce que le maître écrit pour le compte du satellite. */
function fakeDb() {
  const cols = new Map();
  const col = (name) => {
    if (!cols.has(name)) cols.set(name, []);
    const rows = cols.get(name);
    const match = (f = {}) => rows.filter((r) => Object.entries(f).every(([k, v]) => typeof v !== 'object' || v === null ? r[k] === v : true));
    return {
      collectionName: name, _rows: rows,
      find: (f) => { let out = match(f); const c = { sort: (s) => { const [[k, d]] = Object.entries(s); out = [...out].sort((a, b) => (a[k] - b[k]) * d); return c; }, skip: () => c, limit: (n) => { out = out.slice(0, n); return c; }, toArray: async () => out.map((x) => ({ ...x })) }; return c; },
      findOne: async (f) => match(f)[0] ?? null,
      countDocuments: async (f) => match(f).length,
      insertOne: async (d) => { const doc = { _id: new ObjectId(), ...d }; rows.push(doc); return { acknowledged: true, insertedId: doc._id }; },
      insertMany: async (ds) => { for (const d of ds) rows.push({ _id: new ObjectId(), ...d }); return { acknowledged: true, insertedCount: ds.length }; },
      updateOne: async (f, u, o) => { const r = match(f)[0]; if (r) Object.assign(r, u.$set ?? {}); else if (o?.upsert) rows.push({ _id: new ObjectId(), ...f, ...(u.$set ?? {}) }); return { matchedCount: r ? 1 : 0 }; },
      updateMany: async () => ({}), deleteOne: async () => ({}), deleteMany: async (f) => { for (const r of match(f)) rows.splice(rows.indexOf(r), 1); return {}; },
      createIndex: async () => null,
    };
  };
  return { collection: col, listCollections: () => ({ toArray: async () => [] }), _cols: cols };
}

const demoManifest = (id, extra = {}) => ({
  id, version: '1.0.0', apiVersion: 1, name: id, category: 'server', events: [`${id}.sample`],
  jobs: [{ id: 'collect', handler: 'collect', defaultInterval: '1h' }],
  collections: [{ name: 'samples' }],
  mcp: { tools: [
    { name: `${id.replaceAll('-', '_')}_probe`, description: 'sonde', readOnly: true, handler: 'probe', inputSchema: { type: 'object', properties: { msg: { type: 'string' } } } },
    { name: `${id.replaceAll('-', '_')}_boom`, description: 'échec', readOnly: true, handler: 'boom' },
  ] },
  instanceConfig: { schema: [{ key: 'host', type: 'string', required: true }, { key: 'token', type: 'secret', encrypted: true, required: true }] },
  ...extra,
});
const demoBackend = (id) => `
export async function register(ctx) {
  ctx.router.get('/instances/:id/where', async (req) => {
    const i = await ctx.getInstance(req.params.id);
    return { host: i.config.host, token: i.config.token === 's3cret', role: req.currentUser?.role ?? null, where: i.satelliteId ? 'satellite' : 'local', q: req.query.q ?? null };
  });
  ctx.router.post('/test-connection', { preHandler: ctx.router.requireRole('admin') }, async (req) => {
    const i = req.body.instanceId ? await ctx.getInstance(req.body.instanceId) : null;
    let onSat = false; try { ctx.crypto.encrypt('x'); } catch { onSat = true; } // le satellite n'a pas de clé maître
    return { ok: true, where: i?.satelliteId || onSat ? 'satellite' : 'local', host: req.body.host };
  });
  ctx.router.post('/probe', async (req) => { const i = req.body.instanceId ? await ctx.getInstance(req.body.instanceId) : null; return { where: i ? (i.satelliteId ? 'satellite' : 'local') : 'local', host: req.body.host }; });
  ctx.router.get('/:instanceId/short', async (req) => ({ where: (await ctx.getInstance(req.params.instanceId)).satelliteId ? 'satellite' : 'local' }));
  ctx.router.get('/instances/:id/big', async (req, reply) => reply.type('application/octet-stream').send(Buffer.alloc(Number(req.query.mb) * 1024 * 1024 + 5).map((_, k) => k % 251)));
  ctx.router.post('/instances/:id/act', async (req) => {
    const i = await ctx.getInstance(req.params.id);
    ctx.router.audit?.(req, 'demo-sat.act.run', { target: { type: 'instance', id: i.id }, outcome: 'success', meta: { n: 1 } });
    ctx.router.audit?.(req, 'autre.module.action', { meta: {} }); // préfixe d'un autre module : refusé par le maître
    ctx.router.audit?.(req, 'demo-sat.act.other', { target: { type: 'instance', id: 'autre-id' }, meta: { token: 'x'.repeat(5000) } });
    return { ok: true };
  });
  ctx.router.get('/instances/:id/missing', async (req, reply) => reply.code(404).send({ error: 'nope' }));
  return { mcp: {
    probe: async (args, c) => ({ host: c.instance.config.host, echo: args.msg, token: c.instance.config.token === 's3cret', role: c.principal?.role ?? null, at: new Date(), where: c.instance.satelliteId ? 'satellite' : 'local' }),
    boom: async () => { throw new Error('échec simulé'); },
  }, jobs: { collect: async (instance, ctx2, { signal }) => {
    const iid = String(instance._id);
    const samples = ctx.db.forInstance(iid).collection('samples');
    await samples.insertOne({ v: 42, host: instance.config.host, at: new Date() });
    ctx.events.emit('${id}.sample', { v: 42 }, { instanceId: iid, severity: 'warning' });
    const rows = await samples.find({}).sort({ v: -1 }).limit(5).toArray();
    return { status: rows.length ? 'ok' : 'down', seenToken: instance.config.token === 's3cret', date: rows[0]?.at instanceof Date, signal: !!signal };
  } } };
}`;
function addModule(dir, id, extra) {
  mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
  writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(demoManifest(id, extra)));
  writeFileSync(path.join(dir, id, 'backend', 'index.js'), demoBackend(id));
}
/** Module « pont » : exerce `ctx.instancesIndex` et `ctx.mcp` (permissions pontées vers le maître). */
function addBridgeModule(dir, id) {
  mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
  const m = demoManifest(id, { permissions: ['instances:read', 'mcp:invoke'] });
  m.mcp.tools = [{ name: `${id.replaceAll('-', '_')}_bridge`, description: 'pont', readOnly: true, handler: 'bridge', inputSchema: { type: 'object' } }];
  m.jobs = []; m.collections = [];
  writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(m));
  writeFileSync(path.join(dir, id, 'backend', 'index.js'), `export async function register(ctx) { return { mcp: { bridge: async (args, c) => {
    const index = await c.instancesIndex.list();
    const tools = await c.mcp.listTools({ role: 'admin' });
    const ok = await c.mcp.callTool('ologicos_list_instances', {}, { readOnly: true, role: 'admin' });
    const denied = await c.mcp.callTool('core_trigger_system_update', {}, { role: 'admin' });
    const unknown = await c.mcp.callTool('bad name!', {}, {}).catch((e) => ({ error: e.code }));
    return { index, modules: c.instancesIndex.installedModules().map((x) => x.moduleId), tools: tools.map((t) => t.name), ok: ok.found && !ok.isError, denied: denied.isError, unknown };
  } } }; }`);
}
/** Module « comptes » : identification pontée (`users:*`) et mise à jour de configuration (`instances:manage`) depuis un satellite. */
function addUsersModule(dir, id) {
  mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
  const m = demoManifest(id, { permissions: ['users:resolve', 'users:verify', 'users:credential', 'instances:manage'] });
  m.instanceConfig.schema.push({ key: 'ologicosUsers', type: 'string' }, { key: 'ologicosGroups', type: 'string' }, { key: 'note', type: 'string' });
  m.mcp.tools = [{ name: `${id.replaceAll('-', '_')}_who`, description: 'identification', readOnly: false, destructive: false, handler: 'who', inputSchema: { type: 'object' } }];
  m.jobs = []; m.collections = [];
  writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(m));
  writeFileSync(path.join(dir, id, 'backend', 'index.js'), `export async function register(ctx) { return { mcp: { who: async (args, c) => {
    const [good, bad, other, hash, none] = [args.good, args.bad, args.other].map(() => null);
    const t = async (fn) => { try { return await fn(); } catch (e) { return { error: e.code ?? e.message }; } };
    return {
      where: c.instance.satelliteId ? 'satellite' : 'local', keys: Object.keys(ctx.users).sort(),
      resolve: await t(() => ctx.users.resolve(args.ok)),
      verifyOk: await t(() => ctx.users.verifyPassword(args.ok, args.password)),
      verifyBad: await t(() => ctx.users.verifyPassword(args.ok, 'mauvais')),
      verifyTfa: await t(() => ctx.users.verifyPassword(args.tfa, args.password)),
      verifyTfaAllowed: await t(() => ctx.users.verifyPassword(args.tfa, args.password, { allowTwoFactor: true })),
      verifyOther: await t(() => ctx.users.verifyPassword(args.other, args.password)),
      resolveOther: await t(() => ctx.users.resolve(args.other)),
      group: await t(() => ctx.users.resolveGroup(args.group)),
      groupOther: await t(() => ctx.users.resolveGroup(args.otherGroup)),
      verifyMember: await t(() => ctx.users.verifyPassword(args.member, args.password)),
      nt: await t(() => ctx.users.getNtHash(args.ok)),
      ntOther: await t(() => ctx.users.getNtHash(args.other)),
      update: await t(() => ctx.instances.update(c.instance.id, { config: { note: 'mis-a-jour' } })),
      updateOther: await t(() => ctx.instances.update(args.otherInstance, { config: { note: 'pirate' } })),
      create: await t(() => ctx.instances.create({ name: 'x', config: {} })),
    };
  } } }; }`);
}
/** Module « temps réel » : handlers `realtime:session`, émission `realtime:user`, fédération SSH (clé ssh). */
function addRealtimeModule(dir, id) {
  mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
  const m = demoManifest(id, {
    permissions: ['realtime:user', 'realtime:session', 'ssh:federate'],
    events: [`${id}.sample`, `${id}.pong`, `${id}.echo`, `${id}.next`, `${id}.where`, `${id}.bye`],
    satellite: { followsTargets: 'ssh', realtime: { instanceKeys: ['instanceId', 'adhoc.fromInstanceId'], refKeys: ['targetId'], sessionKey: 'sessionId' }, writeOnlyCollections: [{ name: 'audit', key: 'sessionId' }], userCollections: [{ name: 'prefs', key: 'userId' }] },
    federation: { ssh: { hostKey: 'host', portKey: 'port', usernameKey: 'username', passwordKey: 'token', osType: 'linux' } },
  });
  m.instanceConfig.schema.push({ key: 'username', type: 'string' });
  m.jobs = []; m.mcp = { tools: [{ name: `${id.replaceAll('-', '_')}_fed`, description: 'fédération', readOnly: true, handler: 'fed', inputSchema: { type: 'object' } },
    { name: `${id.replaceAll('-', '_')}_audit`, description: 'audit', readOnly: true, handler: 'audit', inputSchema: { type: 'object' } }] };
  writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(m));
  writeFileSync(path.join(dir, id, 'backend', 'index.js'), `export async function register(ctx) {
  const where = () => { try { ctx.crypto.encrypt('x'); } catch (e) { if (e.message === 'UNAVAILABLE_ON_SATELLITE') return 'satellite'; } return 'local'; };
  ctx.realtime.onClientMessage('${id}.echo', async ({ user, socketId }, p) => {
    const inst = await ctx.getInstance(p.instanceId);
    ctx.realtime.emitToUser(user.id, '${id}.pong', { host: inst.config.host, socketId });
    return { sessionId: 'sess-' + p.instanceId, role: user.role, where: where(), uid: user.id };
  });
  ctx.realtime.onClientMessage('${id}.where', async () => ({ where: where() }));
  ctx.realtime.onClientMessage('${id}.next', async ({ user }, p) => ({ got: p.sessionId, user: user.id, where: where() }));
  ctx.realtime.onSocketDisconnect(({ socketId }) => ctx.events.emit('${id}.bye', { socketId }, { severity: 'warning' }));
  return { mcp: {
    fed: async () => ({ list: await ctx.federation.list(), resolved: await ctx.federation.resolve(process.env.TEST_TARGET).then((t) => t.host, (e) => e.code ?? e.message) }),
    audit: async (a) => { const c = ctx.db.collection('audit'); await c.insertOne({ sessionId: 's1', n: 1 }); await c.updateOne({ sessionId: 's1' }, { $set: { n: 2 } }); return { read: await c.findOne({ sessionId: 's1' }).then(() => 'ok', (e) => e.code) }; },
  } };
}`);
}
/** Module « sessions » : état en mémoire par site, vue globale via ctx.satellites.fanout (maître seulement). */
function addFanoutModule(dir, id) {
  mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
  const m = demoManifest(id, { permissions: ['satellites:fanout'], satellite: { followsTargets: 'ssh' } });
  m.jobs = []; m.mcp = { tools: [] }; m.collections = [];
  writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(m));
  writeFileSync(path.join(dir, id, 'backend', 'index.js'), `export async function register(ctx) {
  const onSatellite = () => { try { ctx.crypto.encrypt('x'); } catch (e) { if (e.message === 'UNAVAILABLE_ON_SATELLITE') return true; } return false; };
  const sessions = new Map(onSatellite() ? [['s-sat', { sessionId: 's-sat', userId: 'u-other' }], ['s-adm', { sessionId: 's-adm', userId: 'u-other' }]] : [['s-local', { sessionId: 's-local', userId: 'u-other' }]]);
  const me = (req) => ({ id: String(req.currentUser._id ?? req.currentUser.id), role: req.currentUser.role });
  const act = { preHandler: ctx.router.requireRole('admin', 'operator') };
  ctx.router.get('/sessions', act, async (req) => {
    const u = me(req);
    const local = [...sessions.values()].filter((s) => u.role === 'admin' || s.userId === u.id);
    const remote = ctx.satellites ? await ctx.satellites.fanout({ user: req.currentUser, path: '/sessions' }) : [];
    return { sessions: [...local, ...remote.flatMap((r) => (r.body?.sessions ?? []).map((x) => ({ ...x, satelliteId: r.satelliteId })))], ...(remote.some((r) => !r.ok) ? { partial: true } : {}) };
  });
  ctx.router.post('/sessions/:id/close', act, async (req, reply) => {
    const u = me(req); const s = sessions.get(req.params.id);
    if (!s && ctx.satellites) {
      const rs = await ctx.satellites.fanout({ user: req.currentUser, method: 'POST', path: '/sessions/' + encodeURIComponent(req.params.id) + '/close', body: {} });
      if (rs.some((r) => r.ok)) return { ok: true };
    }
    if (!s || (s.userId !== u.id && u.role !== 'admin')) return reply.code(404).send({ error: 'session_not_found' });
    sessions.delete(s.sessionId); return { ok: true };
  });
  return {};
}`);
}
/** Module « route » : outils `noInstance` exécutés sur le satellite de leur cible (satelliteRoute). */
function addRouteModule(dir, id) {
  mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
  const m = demoManifest(id, { satellite: { followsTargets: 'ssh' } });
  m.jobs = []; m.collections = []; m.events = [`${id}.sample`];
  m.mcp = { tools: [
    { name: `${id.replaceAll('-', '_')}_by_ref`, description: 'par cible', readOnly: true, noInstance: true, handler: 'where', satelliteRoute: { refArg: 'targetId' }, inputSchema: { type: 'object', required: ['targetId'], additionalProperties: false, properties: { targetId: { type: 'string', maxLength: 128 } } } },
    { name: `${id.replaceAll('-', '_')}_from`, description: 'depuis une instance', readOnly: true, noInstance: true, handler: 'where', satelliteRoute: { instanceArg: 'fromInstanceId' }, inputSchema: { type: 'object', additionalProperties: false, properties: { fromInstanceId: { type: 'string', maxLength: 64 } } } },
  ] };
  writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(m));
  writeFileSync(path.join(dir, id, 'backend', 'index.js'), `export async function register(ctx) {
  const where = () => { try { ctx.crypto.encrypt('x'); } catch (e) { if (e.message === 'UNAVAILABLE_ON_SATELLITE') return 'satellite'; } return 'local'; };
  return { mcp: { where: async (a, c) => ({ where: where(), instance: c.instance }) } };
}`);
}
/** Serveur factice en failover : le job « ouvre l'écoute » sur son nœud, les hooks de cycle de vie la ferment. */
function addHaModule(dir, id) {
  mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
  const m = demoManifest(id, { satellite: { placement: { modes: ['failover'] } } }); m.mcp = { tools: [] }; m.collections = [];
  writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify(m));
  writeFileSync(path.join(dir, id, 'backend', 'index.js'), `export async function register(ctx) {
  const open = new Map(); (globalThis.__ha ??= []).push(open);
  const close = async (x) => { open.delete(String(x)); };
  return { jobs: { collect: async (i) => { open.set(String(i._id ?? i.id), String(i.satelliteId ?? 'master')); return { status: 'ok' }; } }, onInstanceDisabled: close, onInstanceRemoved: close };
}`);
}
/** Nœuds qui écoutent encore pour cette instance. */
const listening = (id) => (globalThis.__ha ?? []).map((m) => m.get(id)).filter(Boolean).sort();
const until = async (fn, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

async function setup({ real = [], cluster } = {}) {
  const dirs = [mkdtempSync(path.join(os.tmpdir(), 'mods-')), mkdtempSync(path.join(os.tmpdir(), 'sat-'))];
  const [modulesDir, dataDir] = dirs;
  addModule(modulesDir, 'demo-sat', { satellite: { bodyInstanceRoutes: ['/probe'] } });
  addModule(modulesDir, 'demo-ssh', { federation: { ssh: { hostKey: 'host', portKey: 'port', usernameKey: 'username', passwordKey: 'token', osType: 'linux' } }, instanceConfig: { schema: [{ key: 'host', type: 'string', required: true }, { key: 'username', type: 'string' }, { key: 'token', type: 'secret', encrypted: true, required: true }] } });
  addModule(modulesDir, 'demo-gated', { permissions: ['events:subscribe'] });
  addBridgeModule(modulesDir, 'demo-bridge');
  addUsersModule(modulesDir, 'demo-users');
  addRealtimeModule(modulesDir, 'demo-rt');
  addFanoutModule(modulesDir, 'demo-fan');
  addRouteModule(modulesDir, 'demo-route');
  addHaModule(modulesDir, 'demo-ha');
  for (const m of real) cpSync(moduleDir(m), path.join(modulesDir, m), { recursive: true });
  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const config = { ...loadConfig({ OLOGICOS_SATELLITE_PORT: '0', JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: modulesDir }), ...(cluster ? { clusterOptions: cluster } : {}) };
  const db = fakeDb();
  const app = await buildServer({ withDb: false, repos, config, db, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const token = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@x.io', password: 'correct-horse' } })).json().accessToken;
  const call = (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  call.auth = `Bearer ${token}`;
  await app.listen({ host: '127.0.0.1', port: 0 });
  const url = app.satellite.url; const fingerprint = app.satellite.fingerprint;
  const cleanup = () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); };
  return { app, token, call, url, fingerprint, repos, db, modulesDir, dataDir, cleanup };
}
const config = { host: 'h1', token: 's3cret' };

test('instance déléguée : licence Enterprise, module délégable, satellite valide', async (t) => {
  const { app, call, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  // Sans licence : le satellite ne peut même pas être créé, et une assignation est refusée (402).
  let r = await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'x', config, satelliteId: 'nimporte' });
  assert.equal(r.statusCode, 402); assert.equal(r.json().feature, 'satellites');
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const sat = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json().satellite;
  r = await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'x', config, satelliteId: 'inconnu' });
  assert.equal(r.statusCode, 404);
  r = await call('POST', '/api/instances', { moduleId: 'demo-gated', name: 'y', config, satelliteId: sat.id });
  assert.deepEqual([r.statusCode, r.json().message], [400, 'MODULE_NEEDS_CORE_SERVICES']);
  r = await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'z', config, satelliteId: sat.id });
  assert.equal(r.statusCode, 201); assert.equal(r.json().satelliteId, sat.id);
  assert.equal((await call('GET', `/api/instances/${r.json().id}`)).json().config.token, '********');
  // Suppression d'un satellite encore utilisé : refusée.
  assert.equal((await call('DELETE', `/api/system/satellites/${sat.id}`)).statusCode, 409);
  // Avec `detach=true` : les instances reviennent sur le maître, puis le satellite est supprimé.
  assert.equal((await call('DELETE', `/api/system/satellites/${sat.id}?detach=true`)).statusCode, 204);
  assert.equal((await call('GET', `/api/instances/${r.json().id}`)).json().satelliteId, null);
});

test('job exécuté sur le satellite : secrets en mémoire, base par procuration, événement relayé, hors ligne = pause', async (t) => {
  const { app, call, url, repos, db, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const inst = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'cible', config, satelliteId: satellite.id })).json();
  const sched = app.modules.scheduler;

  // Satellite hors ligne : collecte en pause, aucun échec compté, statut inconnu.
  const paused = await sched.runNow('demo-sat', 'collect', inst.id);
  assert.equal(paused.status, 'skipped');
  assert.equal(db.collection('mod_demo_sat_samples')._rows.length, 0);

  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, version: '0.5.0', log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop());
  sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected), String(sat.agent.status.lastError));

  const run = await sched.runNow('demo-sat', 'collect', inst.id);
  assert.equal(run.status, 'ok', run.error);
  assert.deepEqual([run.result.status, run.result.seenToken, run.result.date], ['ok', true, true]); // secret vu par le satellite ; Date préservée (EJSON)
  const rows = db.collection('mod_demo_sat_samples')._rows;
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].instanceId, rows[0].host], [inst.id, 'h1']);
  assert.ok(repos.events._all.some((e) => e.type === 'demo-sat.sample' && e.instanceId === inst.id), 'événement relayé sur le bus du maître');
  assert.equal((await call('GET', `/api/instances/${inst.id}`)).json().status, 'ok');
  assert.ok(!JSON.stringify(repos.events._all).includes('s3cret'));

  // Retour au maître : le satellite est prévenu et l'instance s'exécute localement.
  const back = await call('PATCH', `/api/instances/${inst.id}`, { satelliteId: null });
  assert.equal(back.json().satelliteId, null);
  const local = await sched.runNow('demo-sat', 'collect', inst.id);
  assert.equal(local.status, 'ok', local.error);
  assert.equal(db.collection('mod_demo_sat_samples')._rows.length, 2);
});

test('passerelle base : un satellite ne sort pas de son périmètre', async (t) => {
  const { app, call, url, db, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const a = (await call('POST', '/api/system/satellites', { name: 'A' })).json();
  const b = (await call('POST', '/api/system/satellites', { name: 'B' })).json();
  const ia = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'ia', config, satelliteId: a.satellite.id })).json();
  const ib = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'ib', config, satelliteId: b.satellite.id })).json();
  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken: a.enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected), String(sat.agent.status.lastError));
  const q = (msg) => sat.agent.call('db', { args: '[{}]', ...msg });
  const enc = (v) => JSON.stringify(v);
  const C = 'mod_demo_sat_samples';
  assert.equal((await q({ collection: C, op: 'findOne', args: enc([{ instanceId: ia.id }]) })).ok, true);
  assert.equal((await q({ collection: C, op: 'findOne', args: enc([{ instanceId: ib.id }]) })).code, 'FORBIDDEN', 'instance d\'un autre satellite');
  assert.equal((await q({ collection: C, op: 'findOne', args: enc([{ instanceId: { $ne: ia.id } }]) })).code, 'FORBIDDEN', 'opérateur sur instanceId');
  assert.equal((await q({ collection: 'users', op: 'findOne' })).code, 'BAD_REQUEST');
  assert.equal((await q({ collection: 'mod_other_things', op: 'findOne' })).code, 'FORBIDDEN', 'module non hébergé');
  assert.equal((await q({ collection: C, op: 'findOne', args: enc([{ instanceId: ia.id, $where: '1' }]) })).code, 'BAD_REQUEST');
  assert.equal((await q({ collection: C, op: 'insertOne', args: enc([{ instanceId: ib.id, v: 1 }]) })).code, 'FORBIDDEN');
  assert.equal((await q({ collection: C, op: 'deleteMany', args: enc([{}]) })).code, 'FORBIDDEN', 'suppression transversale');
  assert.equal((await q({ collection: C, op: 'updateOne', args: enc([{ instanceId: ia.id }, { $set: { instanceId: ib.id } }]) })).code, 'FORBIDDEN');
  assert.equal((await q({ collection: C, op: 'dropDatabase' })).code, 'BAD_REQUEST');
  assert.equal(db.collection(C)._rows.length, 0);
});

test('outil MCP d\'une instance déléguée : exécuté sur le satellite, erreurs et hors ligne propres', async (t) => {
  const { app, call, url, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const remote = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'distante', config, satelliteId: satellite.id })).json();
  const local = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'locale', config })).json();
  const rt = app.modules.toolRuntime;
  const who = { type: 'internal', name: 'test', modules: ['*'], readOnly: false, role: 'admin' };

  let r = await rt.callTool(who, 'demo_sat_probe', { instanceId: remote.id, msg: 'salut' });
  assert.equal(r.isError, true); assert.match(r.message, /satellite hors ligne/); // jamais de repli sur le maître

  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  r = await rt.callTool(who, 'demo_sat_probe', { instanceId: remote.id, msg: 'salut' });
  assert.equal(r.isError, false, r.message);
  assert.deepEqual([r.value.where, r.value.host, r.value.echo, r.value.token, r.value.role], ['satellite', 'h1', 'salut', true, 'admin']);
  assert.ok(r.value.at instanceof Date);
  r = await rt.callTool(who, 'demo_sat_boom', { instanceId: remote.id });
  assert.deepEqual([r.isError, r.message], [true, 'échec simulé']);
  r = await rt.callTool(who, 'demo_sat_probe', { instanceId: local.id, msg: 'x' });
  assert.equal(r.value.where, 'local');
});

test('routes HTTP d\'une instance déléguée : relayées après les contrôles du maître', async (t) => {
  const { app, token, call, url, repos, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await repos.users.create({ email: 'op@x.io', passwordHash: await hashPassword('correct-horse'), role: 'operator' });
  const opToken = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'op@x.io', password: 'correct-horse' } })).json().accessToken;
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const remote = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'distante', config, satelliteId: satellite.id })).json();
  const local = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'locale', config })).json();
  const base = '/api/modules/demo-sat';

  let r = await call('GET', `${base}/instances/${remote.id}/where`);
  assert.deepEqual([r.statusCode, r.json().message], [503, 'SATELLITE_OFFLINE']); // jamais de repli sur le maître

  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  r = await call('GET', `${base}/instances/${remote.id}/where?q=a%20b`);
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { host: 'h1', token: true, role: 'admin', where: 'satellite', q: 'a b' });
  assert.equal((await call('GET', `${base}/instances/${local.id}/where`)).json().where, 'local');
  assert.equal((await call('GET', `${base}/${remote.id}/short`)).json().where, 'satellite', 'convention /:instanceId relayée aussi');
  assert.equal((await call('GET', `${base}/${local.id}/short`)).json().where, 'local');

  r = await call('POST', `${base}/test-connection`, { instanceId: remote.id, host: 'nouvel-hote' });
  assert.deepEqual(r.json(), { ok: true, where: 'satellite', host: 'nouvel-hote' });
  assert.equal((await call('POST', `${base}/test-connection`, { host: 'x' })).json().where, 'local'); // sans instance : maître
  // Configuration pas encore enregistrée : le site vient de l'en-tête, avec les mêmes contrôles qu'à la création.
  const withRunOn = (id, b = { host: 'brouillon' }) => app.inject({ method: 'POST', url: `${base}/test-connection`, payload: b, headers: { authorization: `Bearer ${token}`, 'x-ologicos-run-on': id } });
  assert.deepEqual((await withRunOn(satellite.id)).json(), { ok: true, where: 'satellite', host: 'brouillon' });
  assert.equal((await withRunOn('000000000000000000000000')).statusCode, 404);
  assert.equal((await withRunOn(satellite.id)).statusCode, 200);
  // Création par un formulaire de module (POST /api/instances sans satelliteId dans le corps) : l'en-tête choisit le site.
  const viaHeader = await app.inject({ method: 'POST', url: '/api/instances', payload: { moduleId: 'demo-sat', name: 'par-entete', config }, headers: { authorization: `Bearer ${token}`, 'x-ologicos-run-on': satellite.id } });
  assert.equal(viaHeader.statusCode, 201, viaHeader.body);
  assert.equal(viaHeader.json().satelliteId, satellite.id);
  // Route POST déclarée `bodyInstanceRoutes` (ex. scan ad hoc) : exécutée sur le satellite de l'instance du corps.
  assert.deepEqual((await call('POST', `${base}/probe`, { instanceId: remote.id, host: 'h' })).json(), { where: 'satellite', host: 'h' });
  assert.equal((await call('POST', `${base}/probe`, { instanceId: local.id, host: 'h' })).json().where, 'local');
  assert.equal((await call('POST', `${base}/probe`, { host: 'h' })).json().where, 'local');

  // Les contrôles du maître passent AVANT le relais : un opérateur ne peut pas lancer un test réservé à l'admin.
  const opCall = (m, u, b) => app.inject({ method: m, url: u, payload: b, headers: { authorization: `Bearer ${opToken}` } });
  assert.equal((await opCall('POST', `${base}/test-connection`, { instanceId: remote.id, host: 'x' })).statusCode, 403);
  assert.equal((await opCall('GET', `${base}/instances/${remote.id}/where`)).json().role, 'operator');
  assert.equal((await app.inject({ method: 'GET', url: `${base}/instances/${remote.id}/where` })).statusCode, 401);

  // Audit d'une route relayée : le satellite n'a pas d'auditeur, le maître écrit les entrées valides avec l'identité de la requête.
  const act = await call('POST', `${base}/instances/${remote.id}/act`, {});
  assert.equal(act.statusCode, 200, act.body);
  await new Promise((r) => setTimeout(r, 50));
  const rows = repos.audit._all.filter((a) => a.action.startsWith('demo-sat.act.'));
  assert.deepEqual(rows.map((a) => a.action).sort(), ['demo-sat.act.other', 'demo-sat.act.run']); // préfixe d'un autre module refusé
  const run = rows.find((a) => a.action === 'demo-sat.act.run');
  assert.deepEqual([run.actorEmail, run.targetType, run.targetId, run.outcome], ['admin@x.io', 'instance', remote.id, 'success']);
  assert.equal(run.meta.satelliteId, satellite.id);
  const other = rows.find((a) => a.action === 'demo-sat.act.other');
  assert.equal(other.targetId, null, 'cible limitée à l\'instance relayée'); assert.deepEqual(other.meta, { satelliteId: satellite.id }, 'méta trop grosse écartée');
  assert.equal((await call('POST', `${base}/instances/${local.id}/act`, {})).statusCode, 200);
  // Réponse de plus de 6 Mo : retenue par le satellite, tirée par morceaux par le maître (octets identiques) ; au-delà de 128 Mo : 502.
  r = await call('GET', `${base}/instances/${remote.id}/big?mb=9`);
  assert.equal(r.statusCode, 200);
  assert.equal(r.rawPayload.length, 9 * 1024 * 1024 + 5);
  assert.ok(r.rawPayload.equals(Buffer.alloc(9 * 1024 * 1024 + 5).map((_, i) => i % 251)), 'contenu identique');
  assert.equal((await call('GET', `${base}/instances/${remote.id}/big?mb=7`)).rawPayload.length, 7 * 1024 * 1024 + 5);
  r = await call('GET', `${base}/instances/${remote.id}/big?mb=130`);
  assert.deepEqual([r.statusCode, r.json().error], [502, 'SATELLITE_RESPONSE_TOO_LARGE']);

  // Statut et corps d'erreur du module préservés ; instance inconnue : le maître répond lui-même.
  r = await call('GET', `${base}/instances/${remote.id}/missing`);
  assert.deepEqual([r.statusCode, r.json().error], [404, 'nope']);
  assert.equal((await call('GET', `${base}/instances/000000000000000000000000/where`)).statusCode, 404);
});

test('services pontés (instances:read, mcp:invoke) : module délégable, droits plafonnés par le maître', async (t) => {
  const { app, call, url, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const other = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'autre', config })).json();
  const b = await call('POST', '/api/instances', { moduleId: 'demo-bridge', name: 'pont', config, satelliteId: satellite.id });
  assert.equal(b.statusCode, 201, b.body);
  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  const who = { type: 'internal', name: 'test', modules: ['*'], readOnly: false, role: 'admin' };
  const r = await app.modules.toolRuntime.callTool(who, 'demo_bridge_bridge', { instanceId: b.json().id });
  assert.equal(r.isError, false, r.message);
  assert.ok(r.value.index.some((i) => i.instanceId === other.id), 'index des instances du maître');
  assert.ok(r.value.modules.includes('demo-sat'));
  assert.ok(r.value.ok, 'outil en lecture seule appelé via le maître');
  assert.ok(r.value.denied, 'rôle plafonné : jamais d\'outil cœur d\'administration pour un satellite');
  assert.ok(!r.value.tools.includes('core_trigger_system_update'));
  assert.equal(r.value.unknown.error, 'BAD_REQUEST');

  // Un satellite ne peut pas parler au nom d'un module qu'il n'héberge pas, ni d'un module sans la permission.
  assert.equal((await sat.agent.call('svc', { service: 'mcp', op: 'listTools', moduleId: 'demo-sat', args: '{}' })).code, 'FORBIDDEN');
  assert.equal((await sat.agent.call('svc', { service: 'instancesIndex', op: 'list', moduleId: 'demo-gated', args: '{}' })).code, 'FORBIDDEN');
});

test('temps réel pontés : messages routés vers le satellite, émissions utilisateur bornées, fédération et audit limités', async (t) => {
  const { app, call, url, db, repos, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const remote = (await call('POST', '/api/instances', { moduleId: 'demo-rt', name: 'distante', config: { ...config, username: 'root' }, satelliteId: satellite.id })).json();
  assert.ok(remote.id, JSON.stringify(remote) + JSON.stringify([...app.modules.registry.values()].filter((e) => e.moduleId === 'demo-rt').map((e) => e.error)));
  const local = (await call('POST', '/api/instances', { moduleId: 'demo-rt', name: 'locale', config: { host: 'hl', token: 'x', username: 'root' } })).json();
  process.env.TEST_TARGET = remote.id; t.after(() => { delete process.env.TEST_TARGET; });
  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  const login = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@x.io', password: 'correct-horse' } })).json().accessToken;
  const sock = ioClient(`http://127.0.0.1:${app.server.address().port}`, { path: '/socket.io', auth: { token: login }, transports: ['websocket'] });
  t.after(() => sock.close());
  const events = []; sock.on('user-event', (e) => events.push(e));
  await new Promise((res, rej) => { sock.on('connect', res); sock.on('connect_error', rej); });
  const send = (type, payload) => sock.timeout(5000).emitWithAck('module-message', { moduleId: 'demo-rt', type, payload });

  // Instance sur le satellite : handler exécuté là-bas ; l'émission traverse le maître jusqu'au socket de l'utilisateur.
  let r = await send('demo-rt.echo', { instanceId: remote.id });
  assert.deepEqual([r.ok, r.where, r.role, r.sessionId], [true, 'satellite', 'admin', `sess-${remote.id}`]);
  const adminId = r.uid;
  assert.ok(await until(() => events.some((e) => e.type === 'demo-rt.pong' && e.payload.host === 'h1')), 'événement utilisateur relayé');
  // Message suivant : routé par l'id de session appris à l'ouverture.
  r = await send('demo-rt.next', { sessionId: `sess-${remote.id}` });
  assert.deepEqual([r.ok, r.where], [true, 'satellite']);
  // Connexion « ad hoc » (sans instance cible) : le site est choisi par `adhoc.fromInstanceId`, qui doit être une instance DU module.
  r = await send('demo-rt.where', { adhoc: { host: 'h', fromInstanceId: remote.id } });
  assert.deepEqual([r.ok, r.where], [true, 'satellite']);
  r = await send('demo-rt.where', { adhoc: { host: 'h', fromInstanceId: local.id } });
  assert.deepEqual([r.ok, r.where], [true, 'local']);
  const foreign = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'etrangere', config, satelliteId: satellite.id })).json().id;
  r = await send('demo-rt.where', { adhoc: { host: 'h', fromInstanceId: foreign } });
  assert.deepEqual([r.ok, r.where], [true, 'local'], 'instance d\'un autre module : n\'oriente pas l\'exécution');
  // Cible d'un site qui n'héberge aucune instance du module : refusé, jamais d'exécution de secours.
  const other = (await call('POST', '/api/system/satellites', { name: 'B' })).json();
  const onB = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'surB', config, satelliteId: other.satellite.id })).json().id;
  r = await send('demo-rt.where', { targetId: `demo-sat:${onB}` });
  assert.deepEqual([r.ok, r.error], [false, 'no_instance_on_satellite']);
  // Une cible SSH d'un site SANS instance du module : le satellite héberge le module par ses cibles (satellite.followsTargets).
  const sshOnB = (await call('POST', '/api/instances', { moduleId: 'demo-ssh', name: 'machine', config: { host: 'hb', username: 'root', token: 'x' }, satelliteId: other.satellite.id })).json().id;
  const dirB = mkdtempSync(path.join(os.tmpdir(), 'sat-b-')); t.after(() => rmSync(dirB, { recursive: true, force: true }));
  const satB = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken: other.enrollToken, dataDir: dirB, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => satB.stop()); satB.agent.start();
  assert.ok(await until(() => satB.agent.status.connected));
  r = await send('demo-rt.where', { targetId: `demo-ssh:${sshOnB}` });
  assert.deepEqual([r.ok, r.where], [true, 'satellite']);
  const fedB = await satB.agent.call('svc', { service: 'federation', op: 'list', moduleId: 'demo-rt', args: '{}' });
  assert.equal(fedB.ok, true); assert.deepEqual(JSON.parse(fedB.value).map((x) => x.sourceInstanceId), [sshOnB], 'cibles de CE site seulement');
  assert.equal((await satB.agent.call('svc', { service: 'federation', op: 'list', moduleId: 'demo-sat', args: '{}' })).code, 'FORBIDDEN', 'un module sans followsTargets n\'est pas hébergé par ses cibles');
  // Instance locale : handler local, inchangé.
  r = await send('demo-rt.echo', { instanceId: local.id });
  assert.deepEqual([r.ok, r.where], [true, 'local']);
  r = await send('demo-rt.next', { sessionId: 'inconnue' });
  assert.deepEqual([r.ok, r.where], [true, 'local']);

  // Fermeture du socket navigateur : le satellite libère ce qu'il avait ouvert pour lui.
  sock.close();
  assert.ok(await until(() => repos.events._all.some((e) => e.type === 'demo-rt.bye')), 'disconnect propagé au satellite');

  // Satellite : fédération limitée à ses instances, audit en écriture seule.
  const who = { type: 'internal', name: 'test', modules: ['*'], readOnly: false, role: 'admin' };
  const f = await app.modules.toolRuntime.callTool(who, 'demo_rt_fed', { instanceId: remote.id });
  assert.equal(f.isError, false, f.message);
  assert.deepEqual(f.value.list.map((x) => x.sourceInstanceId), [remote.id], 'seules les cibles de ce satellite');
  assert.equal(f.value.resolved, 'h1');
  const a = await app.modules.toolRuntime.callTool(who, 'demo_rt_audit', { instanceId: remote.id });
  assert.equal(a.value.read, 'FORBIDDEN', 'lecture refusée sur une collection en écriture seule');
  assert.equal(Number(db.collection('mod_demo_rt_audit')._rows[0]?.n?.value ?? db.collection('mod_demo_rt_audit')._rows[0]?.n), 2);
  // resolve d'une instance qui n'appartient pas au satellite : refusé.
  assert.equal((await sat.agent.call('svc', { service: 'federation', op: 'resolve', moduleId: 'demo-rt', args: JSON.stringify({ id: local.id }) })).code, 'FORBIDDEN');
  // Données par utilisateur (favoris/récents) : seulement pour un utilisateur servi par ce satellite, un document à la fois.
  const dbq = (op, args) => sat.agent.call('db', { collection: 'mod_demo_rt_prefs', op, args: JSON.stringify(args) });
  const J = JSON.stringify;
  assert.equal((await dbq('updateOne', [{ userId: adminId }, { $set: { userId: adminId, recents: ['a:1'] } }, { upsert: true }])).ok, true);
  assert.deepEqual(JSON.parse((await dbq('findOne', [{ userId: adminId }])).value).recents, ['a:1']);
  assert.equal(db.collection('mod_demo_rt_prefs')._rows.length, 1, 'écrit sur le maître');
  assert.equal((await dbq('findOne', [{ userId: 'autre-utilisateur' }])).code, 'FORBIDDEN', 'utilisateur non servi par ce satellite');
  assert.equal((await dbq('findOne', [{}])).code, 'FORBIDDEN', 'pas de balayage');
  assert.equal((await dbq('findOne', [{ userId: { $ne: adminId } }])).code, 'FORBIDDEN');
  assert.equal((await dbq('updateOne', [{ userId: adminId }, { $set: { userId: 'autre' } }, { upsert: true }])).code, 'FORBIDDEN', 'pas de déplacement vers un autre utilisateur');
  assert.equal((await dbq('deleteMany', [{ userId: adminId }])).code, 'FORBIDDEN');
  void J;

  const before = events.length; sat.agent.send('rt', { moduleId: 'demo-rt', userId: 'inconnu', type: 'demo-rt.pong', payload: {} });
  await new Promise((r2) => setTimeout(r2, 100)); assert.equal(events.length, before);
});

test('file-manager : stockage d\'une instance déléguée servi par le satellite (flux, transferts, hors ligne)', async (t) => {
  const { app, call, url, modulesDir, dataDir, cleanup } = await setup({ real: ['file-manager'] }); t.after(() => { app.close(); cleanup(); });
  const satDir = mkdtempSync(path.join(os.tmpdir(), 'fm-sat-')); const masterDir = mkdtempSync(path.join(os.tmpdir(), 'fm-master-'));
  t.after(() => { rmSync(satDir, { recursive: true, force: true }); rmSync(masterDir, { recursive: true, force: true }); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const mk = async (name, basePath, satelliteId) => {
    const r = await call('POST', '/api/instances', { moduleId: 'file-manager', name, config: { transport: 'local', basePath, operatorAccess: 'write', aiAccess: 'none' }, ...(satelliteId ? { satelliteId } : {}) });
    assert.equal(r.statusCode, 201, r.body); return `file-manager:${r.json().id}`;
  };
  const remote = await mk('site', satDir, satellite.id); const local = await mk('maître', masterDir);
  const fm = '/api/modules/file-manager';
  const q = (o) => new URLSearchParams(o).toString();
  assert.deepEqual((await call('GET', `${fm}/storages`)).json().storages.map((x) => x.ref).sort(), [remote, local].sort());

  // Hors ligne : jamais de repli sur le disque du maître.
  let r = await call('GET', `${fm}/fs/list?${q({ storage: remote })}`);
  assert.notEqual(r.statusCode, 200, 'satellite hors ligne');

  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  r = await call('GET', `${fm}/fs/list?${q({ storage: remote })}`);
  assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().entries, []);
  // Écriture en flux (3 Mo : plusieurs messages, contrôle de flux) puis relecture octet pour octet.
  const big = randomBytes(3 * 1024 * 1024 + 123);
  const put = (storage, p, body, extra = {}) => app.inject({ method: 'POST', url: `${fm}/fs/upload?${q({ storage, path: p, ...extra })}`, payload: body, headers: { authorization: call.auth, 'content-type': 'application/octet-stream' } });
  r = await put(remote, 'gros.bin', big);
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(readFileSync(path.join(satDir, 'gros.bin')).equals(big), 'fichier écrit sur le site');
  assert.equal((await put(remote, 'gros.bin', big)).statusCode, 409, 'EXISTS propagé');
  r = await call('POST', `${fm}/fs/download-ticket`, { storage: remote, path: 'gros.bin' });
  assert.equal(r.statusCode, 200, r.body);
  const dl = await app.inject({ method: 'GET', url: r.json().url });
  assert.equal(dl.statusCode, 200); assert.ok(dl.rawPayload.equals(big), 'téléchargement identique');
  assert.equal((await call('POST', `${fm}/fs/mkdir`, { storage: remote, path: 'docs' })).statusCode, 200);
  assert.equal((await call('POST', `${fm}/fs/rename`, { storage: remote, from: 'gros.bin', to: 'docs/gros.bin' })).statusCode, 200);
  assert.deepEqual((await call('GET', `${fm}/fs/list?${q({ storage: remote, path: 'docs' })}`)).json().entries.map((e) => e.name), ['gros.bin']);
  assert.equal((await call('GET', `${fm}/fs/list?${q({ storage: remote, path: '../..' })}`)).statusCode >= 400, true, 'évasion de chemin refusée');

  // Transfert site → maître (flux du satellite vers le disque du maître), puis suppression côté site.
  assert.equal((await call('POST', `${fm}/fs/mkdir`, { storage: local, path: 'copie' })).statusCode, 200);
  r = await call('POST', `${fm}/transfers`, { from: { storage: remote, paths: ['docs'] }, to: { storage: local, path: 'copie' }, move: false, conflict: 'error' });
  assert.equal(r.statusCode, 202, r.body);
  assert.ok(await until(async () => (await call('GET', `${fm}/transfers`)).json().transfers.every((x) => x.status === 'done' || x.status === 'failed')));
  assert.equal((await call('GET', `${fm}/transfers`)).json().transfers[0].status, 'done', JSON.stringify((await call('GET', `${fm}/transfers`)).json().transfers[0]));
  assert.ok(readFileSync(path.join(masterDir, 'copie', 'docs', 'gros.bin')).equals(big));
  assert.equal((await call('POST', `${fm}/fs/delete`, { storage: remote, paths: ['docs'] })).statusCode, 200);
  assert.deepEqual(readdirSync(satDir), []);

  // test-connection d'une instance déléguée : exécuté sur le satellite (ctx.storage.test).
  r = await call('POST', `${fm}/test-connection`, { instanceId: remote.split(':')[1], config: { transport: 'local', basePath: satDir } });
  assert.deepEqual([r.statusCode, r.json().ok], [200, true]);
  assert.equal((await call('POST', `${fm}/test-connection`, { instanceId: remote.split(':')[1], config: { transport: 'local', basePath: path.join(satDir, 'absent') } })).json().ok, false);
});

test('vue globale (satellites:fanout) : sessions des satellites listées et fermées depuis le maître, droits réappliqués', async (t) => {
  const { app, call, url, repos, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await repos.users.create({ email: 'op@x.io', passwordHash: await hashPassword('correct-horse'), role: 'operator' });
  const opToken = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'op@x.io', password: 'correct-horse' } })).json().accessToken;
  const op = (m, u, b) => app.inject({ method: m, url: u, payload: b, headers: { authorization: `Bearer ${opToken}` } });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  assert.equal((await call('POST', '/api/instances', { moduleId: 'demo-fan', name: 'site', config, satelliteId: satellite.id })).statusCode, 201);
  const base = '/api/modules/demo-fan';
  const ids = async (c) => { const r = (await c('GET', `${base}/sessions`)).json(); return { ids: r.sessions.map((x) => x.sessionId).sort(), partial: r.partial === true, sat: r.sessions.find((x) => x.sessionId === 's-sat')?.satelliteId }; };

  // Satellite hors ligne : liste du maître seulement, signalée incomplète.
  assert.deepEqual(await ids(call), { ids: ['s-local'], partial: true, sat: undefined });

  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  assert.deepEqual(await ids(call), { ids: ['s-adm', 's-local', 's-sat'], partial: false, sat: satellite.id });
  assert.deepEqual((await ids(op)).ids, [], 'un opérateur ne voit que ses propres sessions, sur chaque site');
  // Fermeture d'une session distante : refusée à un tiers (droits réappliqués sur le satellite), permise à l'admin.
  assert.equal((await op('POST', `${base}/sessions/s-sat/close`)).statusCode, 404);
  assert.equal((await call('POST', `${base}/sessions/s-sat/close`)).statusCode, 200);
  assert.deepEqual((await ids(call)).ids, ['s-adm', 's-local']);
  assert.equal((await call('POST', `${base}/sessions/inconnue/close`)).statusCode, 404);
  // Satellite B : aucune instance du module, mais une cible SSH → il est atteint aussi (instance nulle), ses sessions apparaissent.
  const other = (await call('POST', '/api/system/satellites', { name: 'B' })).json();
  await call('POST', '/api/instances', { moduleId: 'demo-ssh', name: 'machine', config: { host: 'hb', username: 'root', token: 'x' }, satelliteId: other.satellite.id });
  const dirB = mkdtempSync(path.join(os.tmpdir(), 'sat-b-')); t.after(() => rmSync(dirB, { recursive: true, force: true }));
  const satB = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken: other.enrollToken, dataDir: dirB, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => satB.stop()); satB.agent.start();
  assert.ok(await until(() => satB.agent.status.connected));
  assert.equal((await ids(call)).ids.filter((x) => x === 's-adm').length, 2, 'sessions de A et de B');
  // Chemin hors module ou invalide : jamais relayé.
  const rs = await app.modules.registry.get('demo-fan').ctx.satellites.fanout({ user: { id: 'x', role: 'admin' }, path: '/../../api/system/users' });
  assert.deepEqual(rs, []);
});

test('outil noInstance routé (satelliteRoute) : exécuté sur le satellite de la cible, jamais sur un site sans instance du module', async (t) => {
  const { app, call, url, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const a = (await call('POST', '/api/system/satellites', { name: 'A' })).json();
  const b = (await call('POST', '/api/system/satellites', { name: 'B' })).json();
  const mk = async (moduleId, name, satelliteId) => (await call('POST', '/api/instances', { moduleId, name, config: moduleId === 'demo-ssh' ? { host: 'hb', username: 'root', token: 'x' } : config, ...(satelliteId ? { satelliteId } : {}) })).json().id;
  const routeOnA = await mk('demo-route', 'ra', a.satellite.id); const routeLocal = await mk('demo-route', 'rl');
  const targetA = await mk('demo-sat', 'ta', a.satellite.id); const targetB = await mk('demo-sat', 'tb', b.satellite.id); const targetLocal = await mk('demo-sat', 'tl');
  const rt = app.modules.toolRuntime;
  const who = { type: 'internal', name: 'test', modules: ['*'], readOnly: false, role: 'admin' };
  const run = (name, args) => rt.callTool(who, name, args);

  let r = await run('demo_route_by_ref', { targetId: `demo-sat:${targetA}` });
  assert.equal(r.isError, true); assert.match(r.message, /satellite hors ligne/); // jamais de repli sur le maître

  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken: a.enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  r = await run('demo_route_by_ref', { targetId: `demo-sat:${targetA}` });
  assert.deepEqual([r.isError, r.value?.where, r.value?.instance], [false, 'satellite', null], r.message);
  assert.equal((await run('demo_route_by_ref', { targetId: `demo-sat:${targetLocal}` })).value.where, 'local');
  assert.equal((await run('demo_route_by_ref', { targetId: 'demo-sat:inconnue' })).value.where, 'local');
  assert.equal((await run('demo_route_from', { fromInstanceId: routeOnA })).value.where, 'satellite');
  assert.equal((await run('demo_route_from', { fromInstanceId: routeLocal })).value.where, 'local');
  assert.equal((await run('demo_route_from', {})).value.where, 'local');
  // Cible SSH d'un site sans instance du module (followsTargets) : exécuté sur ce site.
  const sshOnB = await mk('demo-ssh', 'machine', b.satellite.id);
  const dirB = mkdtempSync(path.join(os.tmpdir(), 'sat-b-')); t.after(() => rmSync(dirB, { recursive: true, force: true }));
  const satB = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken: b.enrollToken, dataDir: dirB, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => satB.stop()); satB.agent.start();
  assert.ok(await until(() => satB.agent.status.connected));
  assert.equal((await run('demo_route_by_ref', { targetId: `demo-ssh:${sshOnB}` })).value?.where, 'satellite');
  // Cible d'un site qui n'héberge aucune instance du module : refusé (pas d'exécution sur le maître).
  const c = (await call('POST', '/api/system/satellites', { name: 'C' })).json(); // aucun module SSH sur ce site
  const targetC = await mk('demo-sat', 'tc', c.satellite.id);
  r = await run('demo_route_by_ref', { targetId: `demo-sat:${targetC}` });
  assert.equal(r.isError, true); assert.match(r.message, /aucune instance du module demo-route/);
  assert.equal((await run('demo_route_by_ref', { targetId: `demo-sat:${targetB}` })).value?.where, 'satellite'); // B héberge le module par ses cibles
  // `fromInstanceId` doit désigner une instance DU module.
  r = await run('demo_route_from', { fromInstanceId: targetA });
  assert.equal(r.isError, true); assert.match(r.message, /instance introuvable/);
});

test('identification pontée (users:*, instances:manage) : le maître vérifie, borné aux comptes des instances du satellite', async (t) => {
  const { app, call, url, modulesDir, dataDir, repos, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const mkUser = async (email, extra = {}) => String((await repos.users.create({ email, passwordHash: await hashPassword('portail-secret'), role: 'viewer', ...extra }))._id);
  const member = await mkUser('member@x.io', { serviceOnly: true });
  const grp = await repos.groups.create({ name: 'Sat' }); const otherGrp = await repos.groups.create({ name: 'Maitre' });
  await repos.users.update(member, { groupIds: [grp.id] });
  const ok = await mkUser('ok@x.io'); const other = await mkUser('other@x.io'); const tfa = await mkUser('tfa@x.io', { twoFactor: { enabled: true } });
  await app.modules.users?.setNtHash?.(ok, '0'.repeat(32));
  const inst = await call('POST', '/api/instances', { moduleId: 'demo-users', name: 'sat', config: { ...config, ologicosUsers: `${ok},${tfa}`, ologicosGroups: grp.id }, satelliteId: satellite.id });
  assert.equal(inst.statusCode, 201, inst.body);
  const foreign = (await call('POST', '/api/instances', { moduleId: 'demo-users', name: 'maitre', config: { ...config, ologicosUsers: other, ologicosGroups: otherGrp.id } })).json();
  const sat = createSatellite({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  const who = { type: 'internal', name: 'test', modules: ['*'], readOnly: false, role: 'admin' };
  const r = await app.modules.toolRuntime.callTool(who, 'demo_users_who', { instanceId: inst.json().id, ok, tfa, other, group: grp.id, otherGroup: otherGrp.id, member, password: 'portail-secret', otherInstance: foreign.id });
  assert.equal(r.isError, false, r.message);
  const v = r.value;
  assert.equal(v.where, 'satellite');
  assert.deepEqual(v.keys, ['clearNtHash', 'getNtHash', 'resolve', 'resolveGroup', 'setNtHash', 'verifyAppPassword', 'verifyPassword']);
  assert.deepEqual(v.group.memberIds, [member], 'groupe sélectionné dans une instance de CE satellite');
  assert.equal(v.groupOther.error, 'FORBIDDEN', 'groupe d\'une instance d\'un autre site');
  assert.deepEqual(v.verifyMember, { ok: true }, 'membre d\'un groupe autorisé, compte de service : mot de passe vérifié');
  assert.equal(v.resolve.id, ok); assert.equal(v.resolve.email, 'ok@x.io'); assert.ok(!JSON.stringify(v.resolve).includes('passwordHash'));
  assert.deepEqual(v.verifyOk, { ok: true }, 'mot de passe du portail vérifié par le maître');
  assert.deepEqual(v.verifyBad, { ok: false, reason: 'BAD_PASSWORD' });
  assert.deepEqual(v.verifyTfa, { ok: false, reason: 'TWO_FACTOR' }, 'compte 2FA refusé par défaut, raison transmise au module');
  assert.deepEqual(v.verifyTfaAllowed, { ok: false, reason: 'TWO_FACTOR' }, 'le satellite ne peut pas lever le 2FA si aucune instance du site ne l\'autorise');
  assert.deepEqual([v.verifyOther.error, v.resolveOther.error, v.ntOther.error], ['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN'], 'compte non listé dans une instance de CE satellite');
  assert.equal(v.nt, null, 'hash NT relu par le maître (aucun défini ici), sans erreur');
  assert.deepEqual(v.update, { ok: true });
  assert.equal((await call('GET', `/api/instances/${inst.json().id}`)).json().config.note, 'mis-a-jour', 'configuration mise à jour sur le maître');
  assert.equal(v.updateOther.error, 'FORBIDDEN', 'instance d\'un autre site');
  assert.equal((await call('GET', `/api/instances/${foreign.id}`)).json().config.note, undefined);
  assert.equal(v.create.error, 'UNAVAILABLE_ON_SATELLITE');
  // Pas de service sans la permission, ni pour un module que le satellite n'héberge pas.
  assert.equal((await sat.agent.call('svc', { service: 'users', op: 'verifyPassword', moduleId: 'demo-gated', args: JSON.stringify({ id: ok, password: 'x' }) })).code, 'FORBIDDEN');
  assert.equal((await sat.agent.call('svc', { service: 'users', op: 'resolve', moduleId: 'demo-sat', args: JSON.stringify({ id: ok }) })).code, 'FORBIDDEN');
  // Plafond d'essais de mots de passe à travers le maître.
  let last;
  for (let i = 0; i < 12; i++) last = await app.modules.toolRuntime.callTool(who, 'demo_users_who', { instanceId: inst.json().id, ok, other, password: 'portail-secret', otherInstance: foreign.id });
  assert.ok(last.value.verifyBad.error === 'RATE_LIMITED' || last.value.verifyBad.ok === false);
});

/** Cluster de test : horloge pilotée, satellites réels que l'on coupe et rebranche sans arrêter leur processus. */
async function haWorld(t, { started = true } = {}) {
  globalThis.__ha = [];
  let now = Date.now();
  const w = await setup({ cluster: { intervalMs: 20, clock: () => now } });
  const sats = [];
  t.after(async () => { for (const s of sats) await s.stop(); await w.app.close(); w.cleanup(); });
  await w.call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  if (started) now += 70_000; // au-delà de l'attente de démarrage du coordinateur
  return Object.assign(w, {
    pause,
    async satellite(name) {
      const { satellite, enrollToken } = (await w.call('POST', '/api/system/satellites', { name })).json();
      const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sat-ha-'));
      const s = createSatellite({ masterUrl: w.url, masterFingerprint: w.fingerprint, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir: w.modulesDir, heartbeatMs: 200 });
      sats.push(s); t.after(() => rmSync(dataDir, { recursive: true, force: true }));
      s.agent.start(); assert.ok(await until(() => s.agent.status.connected));
      return { id: satellite.id, agent: s.agent };
    },
    async create(name, extra) {
      const r = await w.call('POST', '/api/instances', { moduleId: 'demo-ha', name, config, ...extra });
      assert.equal(r.statusCode, 201, r.body); return r.json().id;
    },
    run: (id) => w.app.modules.scheduler.runNow('demo-ha', 'collect', id),
    active: async (id) => (await w.call('GET', `/api/instances/${id}`)).json().satelliteId,
    /** Laisse le coordinateur observer l'état, puis fait passer son délai (grâce et attente de démarrage). */
    async elapse(seconds = 70) { await pause(150); now += seconds * 1000; await pause(150); },
    async reconnect(sat) { sat.agent.start(); assert.ok(await until(() => sat.agent.status.connected)); },
  });
}
const failover = (nodes, extra = {}) => ({ placement: { mode: 'failover', nodes, graceSeconds: 5, ...extra } });

test('cluster : un satellite coupé puis rebranché libère l\'instance promue ailleurs', async (t) => {
  const w = await haWorld(t);
  const a = await w.satellite('A'); const b = await w.satellite('B');
  const id = await w.create('x', failover([a.id, b.id]));
  await w.run(id);
  a.agent.stop(); await w.elapse();
  assert.equal(await w.active(id), b.id);
  await w.run(id);
  await w.reconnect(a);
  assert.ok(await until(() => listening(id).length === 1), String(listening(id)));
  assert.deepEqual(listening(id), [b.id]);
});

test('cluster : failback depuis le maître — le maître libère son écoute', async (t) => {
  const w = await haWorld(t);
  const a = await w.satellite('A'); a.agent.stop(); await w.pause(200);
  const id = await w.create('y', failover([a.id, null], { failback: true }));
  await w.run(id);
  assert.deepEqual(listening(id), ['master']);
  await w.reconnect(a); await w.elapse(); await w.elapse();
  assert.equal(await w.active(id), a.id);
  await w.run(id);
  assert.deepEqual(listening(id), [a.id]);
});

test('déplacement du maître vers un satellite : le maître libère son écoute', async (t) => {
  const w = await haWorld(t);
  const a = await w.satellite('A');
  const id = await w.create('z');
  await w.run(id);
  await w.call('PATCH', `/api/instances/${id}`, { satelliteId: a.id });
  await w.run(id);
  assert.deepEqual(listening(id), [a.id]);
});

for (const op of ['désactivée', 'supprimée']) {
  test(`instance ${op} pendant la coupure : libérée au retour du satellite`, async (t) => {
    const w = await haWorld(t);
    const a = await w.satellite('A');
    const id = await w.create('d', { satelliteId: a.id });
    await w.run(id);
    a.agent.stop(); await w.pause(200);
    const r = op === 'supprimée' ? await w.call('DELETE', `/api/instances/${id}`) : await w.call('PATCH', `/api/instances/${id}`, { enabled: false });
    assert.ok(r.statusCode < 300, r.body);
    await w.reconnect(a);
    assert.ok(await until(() => listening(id).length === 0), String(listening(id)));
  });
}

test('satellite retiré avec détachement : il libère ses instances avant de partir', async (t) => {
  const w = await haWorld(t);
  const a = await w.satellite('A');
  const id = await w.create('r', { satelliteId: a.id });
  await w.run(id);
  assert.equal((await w.call('DELETE', `/api/system/satellites/${a.id}?detach=true`)).statusCode, 204);
  assert.ok(await until(() => listening(id).length === 0), String(listening(id)));
});

test('démarrage du maître : aucun basculement avant 60 s, le temps que les satellites se reconnectent', async (t) => {
  const w = await haWorld(t, { started: false });
  const a = await w.satellite('A'); const b = await w.satellite('B');
  const id = await w.create('w', failover([a.id, b.id]));
  a.agent.stop();
  await w.elapse(20); await w.elapse(20);
  assert.equal(await w.active(id), a.id);
  await w.elapse(30); await w.elapse(10);
  assert.equal(await w.active(id), b.id);
});
