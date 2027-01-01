import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createPushService } from './service.js';
import { pushRoutes } from './routes.js';
import { rotatePushKey } from './rotate.js';
import { isPushEndpoint } from './endpoint.js';
import { createCrypto } from '../crypto/index.js';

const crypto = createCrypto({ masterKey: 'a'.repeat(64), masterKeyId: 'k1' });
const EP = (n) => `https://fcm.googleapis.com/fcm/send/device-${n}`;
const KEYS = { p256dh: 'BPublicKeyOfTheDevice', auth: 'authSecret123' };

function memoryRepo() {
  let keys = null;
  const subs = new Map();
  return {
    subs,
    getKeys: async () => keys,
    insertKeys: async (d) => { keys ??= { ...d }; },
    replacePrivateKey: async (k) => { keys.privateKey = k; },
    list: async () => [...subs.values()],
    listByUser: async (id) => [...subs.values()].filter((s) => s.userId === id),
    findByEndpoint: async (e) => subs.get(e) ?? null,
    upsert: async (s) => { subs.set(s.endpoint, s); },
    remove: async (e) => { subs.delete(e); },
  };
}

function setup({ users = [], instances = [], fail, groupResolver } = {}) {
  const repo = memoryRepo();
  const sent = [];
  let t = 1_000_000;
  const push = createPushService({
    repo, crypto, groupResolver, now: () => t,
    users: { findById: async (id) => users.find((u) => u._id === id) ?? null },
    instances: { findById: async (id) => instances.find((i) => i._id === id) ?? null },
    send: async (sub, payload, opts) => { if (fail) throw Object.assign(new Error('x'), { statusCode: fail }); sent.push({ sub, payload: JSON.parse(payload), opts }); },
  });
  return { push, repo, sent, tick: (ms) => { t += ms; } };
}
const u = (id, extra = {}) => ({ _id: id, role: 'operator', allowedModules: '*', locale: 'fr', tokenVersion: 0, ...extra });

test('seuls les services push connus en HTTPS sont acceptés', () => {
  for (const ok of [EP(1), 'https://web.push.apple.com/QGx', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) assert.equal(isPushEndpoint(ok), true, ok);
  for (const ko of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.io/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@web.push.apple.com/x', 'nope']) assert.equal(isPushEndpoint(ko), false, ko);
});

test('clé privée VAPID chiffrée, rotation possible', async () => {
  const { push, repo } = setup();
  const publicKey = await push.publicKey();
  const stored = await repo.getKeys();
  assert.equal(stored.publicKey, publicKey);
  assert.equal(stored.privateKey.v, 'k1');
  const next = createCrypto({ masterKey: 'b'.repeat(64), masterKeyId: 'k2', oldKeys: `k1:${'a'.repeat(64)}` });
  const r = await rotatePushKey({ repo, crypto: next });
  assert.deepEqual([r.rotated, r.failed.length, (await repo.getKeys()).privateKey.v], [1, 0, 'k2']);
});

test('envoi : droits, seuil, anti-rafale et aucun contenu d’événement', async () => {
  const priv = { _id: 'i1', moduleId: 'm1', visibility: 'private', ownerId: 'a' };
  const users = [u('a'), u('b'), u('c', { notifications: { minSeverity: 'critical' } }), u('r', { allowedModules: ['other'] })];
  const { push, sent, tick } = setup({ users, instances: [priv] });
  for (const x of users) await push.subscribe(x, { endpoint: EP(x._id), keys: KEYS });
  const ev = { type: 'm1.down', severity: 'error', moduleId: 'm1', instanceId: 'i1', payload: { password: 'S3CRET' } };
  await push.onEvent(ev);
  await push.onEvent(ev);
  assert.deepEqual(sent.map((m) => m.sub.endpoint), [EP('a')], 'instance privée : propriétaire seulement, une fois par 5 min');
  assert.ok(!JSON.stringify(sent.map((m) => m.payload)).includes('S3CRET'));
  tick(6 * 60_000);
  await push.onEvent(ev);
  assert.equal(sent.length, 2);
  await push.onEvent({ type: 'x.info', severity: 'info' });
  assert.equal(sent.length, 2);
});

test('droits de groupe pris en compte', async () => {
  const users = [u('g', { allowedModules: [] })];
  const { push, sent } = setup({ users, groupResolver: { apply: async (x) => ({ ...x, allowedModules: ['m1'] }) } });
  await push.subscribe(users[0], { endpoint: EP('g'), keys: KEYS });
  await push.onEvent({ type: 'm1.down', severity: 'error', moduleId: 'm1' });
  assert.equal(sent.length, 1);
});

test('session révoquée, compte désactivé ou abonnement expiré : supprimé', async () => {
  const users = [u('a'), u('b')];
  const { push, repo, sent } = setup({ users });
  for (const x of users) await push.subscribe(x, { endpoint: EP(x._id), keys: KEYS });
  users[0].tokenVersion = 1;
  users[1].isActive = false;
  await push.onEvent({ type: 'core.job.down', severity: 'warning' });
  assert.deepEqual([sent.length, repo.subs.size], [0, 0]);

  const gone = setup({ users: [u('a')], fail: 410 });
  await gone.push.subscribe(u('a'), { endpoint: EP('a'), keys: KEYS });
  await gone.push.onEvent({ type: 'core.job.down', severity: 'warning' });
  assert.equal(gone.repo.subs.size, 0);
});

test('routes : URL hors liste refusée, chacun ne gère que ses appareils', async () => {
  const { push, repo } = setup();
  const app = Fastify();
  let current = u('a');
  app.addHook('onRequest', async (req) => { req.currentUser = current; });
  await app.register(pushRoutes, { push });
  const call = (method, url, payload) => app.inject({ method, url, payload });

  assert.equal((await call('POST', '/api/push/subscriptions', { endpoint: 'https://192.168.1.1/hook/aaaaaaaa', keys: KEYS })).statusCode, 400);
  assert.equal((await call('POST', '/api/push/subscriptions', { endpoint: EP(1), keys: KEYS })).statusCode, 200);
  current = u('b');
  assert.equal((await call('POST', '/api/push/test', { endpoint: EP(1) })).statusCode, 404);
  await call('DELETE', '/api/push/subscriptions', { endpoint: EP(1) });
  assert.equal(repo.subs.size, 1);
  current = u('a');
  assert.equal((await call('POST', '/api/push/test', { endpoint: EP(1) })).statusCode, 200);
  await call('DELETE', '/api/push/subscriptions', { endpoint: EP(1) });
  assert.equal(repo.subs.size, 0);
  await app.close();
});

test('aucun appareil atteint : nouvel essai après 30 s', async () => {
  const repo = memoryRepo();
  let t = 1_000_000; let down = true; let tries = 0;
  const push = createPushService({
    repo, crypto, now: () => t, users: { findById: async () => u('a') }, instances: { findById: async () => null },
    send: async () => { tries++; if (down) throw Object.assign(new Error('x'), { statusCode: 500 }); },
  });
  await push.subscribe(u('a'), { endpoint: EP('a'), keys: KEYS });
  const ev = { type: 'core.job.down', severity: 'warning' };
  await push.onEvent(ev); await push.onEvent(ev);
  assert.equal(tries, 1);
  down = false; t += 31_000;
  await push.onEvent(ev);
  assert.equal(tries, 2);
  t += 31_000;
  await push.onEvent(ev);
  assert.equal(tries, 2);
});
