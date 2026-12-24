// Administration des maîtres secondaires : désignation, capacité, retrait, bascule, renouvellement des clés, routes (RBAC, licence), aucun secret renvoyé.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createCrypto } from '../crypto/index.js';
import { createMemoryLeaseStore } from '../cluster/master-lease.js';
import { parseStandbyConfig } from '../satellite/secondary.js';
import { createMastersService, mongoUriAad, rotateMasterRoleSecrets } from './masters.js';
import { mastersRoutes } from './masters-routes.js';

const KEY = 'a'.repeat(64); const MONGO = 'mongodb://u:motdepasse@10.0.0.1/?replicaSet=rs0';
const SAT = { _id: 's1', name: 'Lyon', status: 'online', version: '1.0.0', masterCapable: true, hostInfo: { address: '10.0.0.9' } };

async function setup({ sats = [SAT], hub = {} } = {}) {
  const w = { t: 1_000_000, rows: new Map(sats.map((s) => [s._id, { ...s }])), sent: [], revoked: [], events: [], lists: [], online: true };
  const service = { get: async (id) => (w.rows.has(String(id)) ? { ...w.rows.get(String(id)) } : null), list: async () => [...w.rows.values()].map((r) => ({ ...r })), touch: async (id, set) => { Object.assign(w.rows.get(String(id)), set); } };
  w.hub = { isOnline: () => w.online, standbyConfig: async (id, m) => { w.sent.push(m); }, standbyRevoke: async (id) => { if (!w.online) throw new Error('SATELLITE_OFFLINE'); w.revoked.push(id); }, broadcastMasters: (l) => w.lists.push(l), ...hub };
  w.store = createMemoryLeaseStore({ clock: () => w.t }); await w.store.ensure(); await w.store.acquire({ holder: 'p', bootId: 'b', ttlMs: 1e9 });
  await w.store.saveNode('p', { kind: 'primary', name: 'Principal', ready: true });
  w.node = { kind: 'primary', store: w.store, masters: async () => w.masters ?? [] };
  w.crypto = createCrypto({ masterKey: KEY, masterKeyId: 'k1' });
  w.m = createMastersService({ node: w.node, service, hub: w.hub, crypto: w.crypto, config: { masterKey: KEY, masterKeyId: 'k1', oldKeys: '', jwtSecret: 'j'.repeat(40), mongoUri: MONGO, mongoDb: 'db' }, bus: { emit: (e) => w.events.push(e) }, log: {}, version: '1.0.0', timers: false, clock: () => w.t });
  return w;
}

test('désignation : refus explicites, adresse déduite, priorité suivante, URI propre chiffrée, aucun secret dans la vue', async () => {
  const w = await setup({ sats: [SAT, { ...SAT, _id: 's2', name: 'Nice', hostInfo: {} }, { ...SAT, _id: 's3', masterCapable: false }, { ...SAT, _id: 's4', version: '0.9.0' }, { ...SAT, _id: 's5', status: 'revoked' }] });
  await assert.rejects(w.m.designate('s3', {}), { code: 'NOT_MASTER_CAPABLE' });
  await assert.rejects(w.m.designate('s4', {}), { code: 'VERSION_MISMATCH' });
  await assert.rejects(w.m.designate('s5', {}), { code: 'NOT_FOUND' });
  await assert.rejects(w.m.designate('s2', {}), { code: 'CHANNEL_URL_REQUIRED' });
  await assert.rejects(w.m.designate('s1', { channelUrl: 'http://x' }), { code: 'INVALID_CHANNEL_URL' });
  await assert.rejects(w.m.designate('s1', { mongoUri: 'http://x' }), { code: 'INVALID_MONGO_URI' });
  w.online = false; await assert.rejects(w.m.designate('s1', {}), { code: 'SATELLITE_OFFLINE' }); w.online = true;
  assert.equal(w.sent.length, 0, 'aucune clé envoyée tant que la demande est refusée');

  const v = await w.m.designate('s1', {}); await w.m.designate('s2', { channelUrl: 'https://nice:3001', mongoUri: 'mongodb://autre/secret' });
  assert.deepEqual([w.sent[0].channelUrl, w.sent[0].mongoUri, w.sent[1].mongoUri], ['https://10.0.0.9:3001', MONGO, 'mongodb://autre/secret']);
  assert.deepEqual([w.rows.get('s1').masterRole.priority, w.rows.get('s2').masterRole.priority], [1, 2]);
  assert.equal(parseStandbyConfig(w.sent[0]).masterKey, KEY, 'le message envoyé est accepté par le secondaire');
  assert.doesNotMatch(JSON.stringify([v, await w.m.view(), ...w.rows.values()]), new RegExp(`mongodb:|motdepasse|${KEY}|j{40}`));
  assert.deepEqual(v.items.map((x) => [x.id, x.active, x.ready]), [['p', true, true], ['s1', false, false]]);

  // Rotation de la clé maître : l'URI propre au secondaire reste lisible.
  const next = createCrypto({ masterKey: 'b'.repeat(64), masterKeyId: 'k2', oldKeys: `k1:${KEY}` });
  const repo = { list: async () => [...w.rows.values()], update: async (id, set) => Object.assign(w.rows.get(id), set) };
  assert.equal((await rotateMasterRoleSecrets({ repo, crypto: next })).rotated, 1);
  assert.equal(next.decrypt(w.rows.get('s2').masterRole.mongoUri, mongoUriAad('s2')), 'mongodb://autre/secret');
});

test('désignation : échec du secondaire non enregistré ; heartbeat reçu pendant l\'envoi des clés sans effet', async () => {
  const w = await setup({ hub: { standbyConfig: async () => { throw Object.assign(new Error('x'), { code: 'MONGO_UNREACHABLE' }); } } });
  await assert.rejects(w.m.designate('s1', {}), { code: 'MONGO_UNREACHABLE' }); assert.equal(w.rows.get('s1').masterRole, undefined);
  // Le secondaire annonce ses clés avant que le rôle ne soit enregistré : elles ne doivent pas être effacées.
  w.hub.standbyConfig = async (id, m) => { await w.m.onHeartbeat(id, { capable: true, rev: m.rev }); };
  await w.m.designate('s1', {}); assert.deepEqual(w.revoked, []); assert.equal(w.rows.get('s1').masterRole.enabled, true);
});

test('heartbeat : capacité, clés renvoyées si elles ont changé (une fois par minute), effacées si le rôle a été retiré hors ligne', async () => {
  const w = await setup({ sats: [{ ...SAT, masterCapable: false }] });
  await w.m.onHeartbeat('s1', { capable: true, rev: null }); assert.equal(w.rows.get('s1').masterCapable, true);
  await w.m.designate('s1', {}); const { rev } = w.sent[0];
  w.t += 61_000; await w.m.onHeartbeat('s1', { capable: true, rev }); assert.equal(w.sent.length, 1);
  await w.m.onHeartbeat('s1', { capable: true, rev: 'ancienne' }); await w.m.onHeartbeat('s1', { capable: true, rev: 'ancienne' }); assert.equal(w.sent.length, 2);
  w.online = false; assert.deepEqual(await w.m.remove('s1'), { erased: false });
  w.online = true; await w.m.onHeartbeat('s1', { capable: true, rev }); assert.deepEqual(w.revoked, ['s1']);
  await w.m.onHeartbeat('inconnu', { capable: true });
});

test('bascule volontaire, retrait du maître actif refusé, alerte unique quand le secondaire n\'est pas prêt', async () => {
  const w = await setup(); await w.m.designate('s1', {});
  await assert.rejects(w.m.promote('s1'), { code: 'MASTER_OFFLINE' }); await assert.rejects(w.m.promote('p'), { code: 'ALREADY_ACTIVE' }); await assert.rejects(w.m.promote('zz'), { code: 'NOT_FOUND' });
  await w.store.saveNode('s1', { kind: 'secondary', name: 'Lyon', ready: false, reasons: ['MODULES_MISSING'] });
  await assert.rejects(w.m.promote('s1'), { code: 'MODULES_MISSING' });
  await w.m.tick(); assert.equal(w.events.length, 0);
  w.t += 95_000; await w.store.saveNode('s1', { kind: 'secondary', name: 'Lyon', ready: false, reasons: ['MODULES_MISSING'] }); await w.m.tick(); await w.m.tick();
  assert.deepEqual(w.events.map((e) => [e.type, e.payload.reason]), [['core.master.standby_not_ready', 'MODULES_MISSING']]);
  await w.store.saveNode('s1', { kind: 'secondary', name: 'Lyon', ready: true }); await w.m.tick(); assert.equal(w.events.at(-1).type, 'core.master.standby_ready');
  assert.deepEqual(await w.m.promote('s1'), { requested: true, id: 's1' }); assert.equal((await w.store.read()).requestedTo, 's1');
  await w.store.release({ holder: 'p', bootId: 'b' }); w.t += 60_000; await w.store.acquire({ holder: 's1', bootId: 'c', ttlMs: 1e9 });
  await assert.rejects(w.m.remove('s1'), { code: 'MASTER_ACTIVE' });
});

test('routes : administrateur seulement, licence cluster pour désigner, confirmation exigée, audit sans secret', async (t) => {
  const w = await setup(); const audits = []; let features = ['satellites', 'cluster'];
  const app = Fastify(); t.after(() => app.close());
  app.decorate('requireRole', (role) => async (req, reply) => { if (req.headers['x-role'] !== role) return reply.code(403).send({ error: 'FORBIDDEN' }); });
  app.decorate('audit', (_req, action, extra) => audits.push({ action, ...extra }));
  await app.register(async (a) => mastersRoutes(a, { masters: w.m, license: { hasFeature: (f) => features.includes(f), getStatus: () => ({ edition: 'pro' }) } }));
  const call = async (method, url, payload, role = 'admin') => { const r = await app.inject({ method, url, payload, headers: { 'x-role': role } }); return [r.statusCode, r.json()]; };
  const role = '/api/system/satellites/s1/master-role';
  for (const [m, u, b] of [['GET', '/api/system/masters'], ['PUT', role, { confirm: true }], ['DELETE', role], ['POST', '/api/system/masters/promote', { id: 's1', confirm: true }], ['PATCH', '/api/system/masters/settings', { failback: true }]]) assert.equal((await call(m, u, b, 'operator'))[0], 403, u);
  assert.equal((await call('PUT', role, {}))[0], 400);
  features = ['satellites']; const [code, body] = await call('PUT', role, { confirm: true }); assert.deepEqual([code, body.feature], [402, 'cluster']); features = ['satellites', 'cluster'];
  assert.equal((await call('PUT', role, { confirm: true, mongoUri: 'mongodb://u:motdepasse@h/' }))[0], 200);
  assert.deepEqual((await call('POST', '/api/system/masters/promote', { id: 's1', confirm: true })), [409, { error: 'MASTER_OFFLINE', message: 'MASTER_OFFLINE' }]);
  const [, set] = await call('PATCH', '/api/system/masters/settings', { failback: true, failbackDelaySeconds: 120 }); assert.deepEqual([set.failback, set.failbackDelaySeconds], [true, 120]);
  assert.deepEqual(audits.map((a) => a.action), ['master.designate', 'master.promote', 'master.settings']); assert.doesNotMatch(JSON.stringify(audits), /motdepasse/);
});

test('configuration reçue par le secondaire : chaque champ est contrôlé', async () => {
  const w = await setup(); await w.m.designate('s1', {}); const ok = w.sent[0];
  for (const bad of [{ masterKey: 'xyz' }, { mongoUri: 'http://x' }, { channelUrl: 'http://x' }, { nodeId: '../x' }, { jwtSecret: '' }, { rev: 'zz' }]) assert.throws(() => parseStandbyConfig({ ...ok, ...bad }), undefined, JSON.stringify(bad));
  assert.throws(() => parseStandbyConfig(null), { code: 'BAD_REQUEST' });
});
