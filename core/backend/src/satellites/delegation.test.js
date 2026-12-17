// Satellites, phase 2 : jobs exécutés sur le satellite, base par procuration, événements relayés, garde-fous.
import { overridePublicKeyForTests } from '../licensing/publicKey.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../licensing/format.js';
import { createSatellite } from '../satellite/runtime.js';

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
      updateOne: async (f, u) => { const r = match(f)[0]; if (r) Object.assign(r, u.$set ?? {}); return { matchedCount: r ? 1 : 0 }; },
      updateMany: async () => ({}), deleteOne: async () => ({}), deleteMany: async (f) => { for (const r of match(f)) rows.splice(rows.indexOf(r), 1); return {}; },
      createIndex: async () => null,
    };
  };
  return { collection: col, listCollections: () => ({ toArray: async () => [] }), _cols: cols };
}

const demoManifest = (id, extra = {}) => ({
  id, version: '1.0.0', apiVersion: 1, name: id, events: [`${id}.sample`],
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
    return { ok: true, where: i?.satelliteId ? 'satellite' : 'local', host: req.body.host };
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
const until = async (fn, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

async function setup() {
  const dirs = [mkdtempSync(path.join(os.tmpdir(), 'mods-')), mkdtempSync(path.join(os.tmpdir(), 'sat-'))];
  const [modulesDir, dataDir] = dirs;
  addModule(modulesDir, 'demo-sat');
  addModule(modulesDir, 'demo-gated', { permissions: ['events:subscribe'] });
  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: modulesDir });
  const db = fakeDb();
  const app = await buildServer({ withDb: false, repos, config, db, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const token = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@x.io', password: 'correct-horse' } })).json().accessToken;
  const call = (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const cleanup = () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); };
  return { app, call, url, repos, db, modulesDir, dataDir, cleanup };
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

  const sat = createSatellite({ masterUrl: url, enrollToken, dataDir, version: '0.5.0', log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop());
  sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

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
  const sat = createSatellite({ masterUrl: url, enrollToken: a.enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));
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

  const sat = createSatellite({ masterUrl: url, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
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
  const { app, call, url, repos, modulesDir, dataDir, cleanup } = await setup(); t.after(() => { app.close(); cleanup(); });
  await repos.users.create({ email: 'op@x.io', passwordHash: await hashPassword('correct-horse'), role: 'operator' });
  const opToken = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'op@x.io', password: 'correct-horse' } })).json().accessToken;
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const remote = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'distante', config, satelliteId: satellite.id })).json();
  const local = (await call('POST', '/api/instances', { moduleId: 'demo-sat', name: 'locale', config })).json();
  const base = '/api/modules/demo-sat';

  let r = await call('GET', `${base}/instances/${remote.id}/where`);
  assert.deepEqual([r.statusCode, r.json().message], [503, 'SATELLITE_OFFLINE']); // jamais de repli sur le maître

  const sat = createSatellite({ masterUrl: url, enrollToken, dataDir, log: { info() {}, warn() {} }, env: { ...process.env, LOG_LEVEL: 'silent' }, modulesDir, heartbeatMs: 200 });
  t.after(() => sat.stop()); sat.agent.start();
  assert.ok(await until(() => sat.agent.status.connected));

  r = await call('GET', `${base}/instances/${remote.id}/where?q=a%20b`);
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { host: 'h1', token: true, role: 'admin', where: 'satellite', q: 'a b' });
  assert.equal((await call('GET', `${base}/instances/${local.id}/where`)).json().where, 'local');

  r = await call('POST', `${base}/test-connection`, { instanceId: remote.id, host: 'nouvel-hote' });
  assert.deepEqual(r.json(), { ok: true, where: 'satellite', host: 'nouvel-hote' });
  assert.equal((await call('POST', `${base}/test-connection`, { host: 'x' })).json().where, 'local'); // sans instance : maître

  // Les contrôles du maître passent AVANT le relais : un opérateur ne peut pas lancer un test réservé à l'admin.
  const opCall = (m, u, b) => app.inject({ method: m, url: u, payload: b, headers: { authorization: `Bearer ${opToken}` } });
  assert.equal((await opCall('POST', `${base}/test-connection`, { instanceId: remote.id, host: 'x' })).statusCode, 403);
  assert.equal((await opCall('GET', `${base}/instances/${remote.id}/where`)).json().role, 'operator');
  assert.equal((await app.inject({ method: 'GET', url: `${base}/instances/${remote.id}/where` })).statusCode, 401);

  // Statut et corps d'erreur du module préservés ; instance inconnue : le maître répond lui-même.
  r = await call('GET', `${base}/instances/${remote.id}/missing`);
  assert.deepEqual([r.statusCode, r.json().error], [404, 'nope']);
  assert.equal((await call('GET', `${base}/instances/000000000000000000000000/where`)).statusCode, 404);
});
