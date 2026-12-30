import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../config/env.js';
import { createMemoryInstanceIdentityRepo } from '../repos/instance-identity.js';
import { createMemoryLicenseRepo } from '../repos/license.js';
import { CHECKIN_URL, createCheckinService } from './checkin.js';
import { b64urlEncode, KEY_PREFIX, signingInput } from './format.js';
import { createLicenseService } from './service.js';

const KEY = 'OLOGIC-V1.secretpayload.secretsignature';
const community = { getStatus: () => ({ licenseId: null, licensedTier: null, state: 'community', expiresAt: null }) };

/** Faux service de licences local : aucun test n'atteint le vrai domaine. */
async function fakeServer(t, handler) {
  const bodies = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    bodies.push({ path: req.url, body: raw && JSON.parse(raw) });
    handler(req, res, bodies.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}/checkin`, bodies };
}
const ok = (_req, res) => res.writeHead(204).end();
const make = (o) => createCheckinService({
  repo: createMemoryInstanceIdentityRepo(), licenseRepo: createMemoryLicenseRepo(), license: community,
  config: { licensingEnabled: true, deploymentMode: 'docker' }, version: '1.2.3', ...o,
});

test('configuration : actif par défaut, OLOGICOS_LICENSING=off le coupe ; URL officielle en HTTPS', () => {
  assert.equal(loadConfig({}).licensingEnabled, true);
  assert.equal(loadConfig({ OLOGICOS_LICENSING: 'on' }).licensingEnabled, true);
  for (const v of ['off', 'OFF', 'false', '0']) assert.equal(loadConfig({ OLOGICOS_LICENSING: v }).licensingEnabled, false, v);
  assert.equal(CHECKIN_URL, 'https://licensing.ordilogic.ca/api/v1/instances/checkin');
});

test('sans licence : identité, type d’installation et matériel ; identifiant stable d’un démarrage à l’autre', async (t) => {
  const { url, bodies } = await fakeServer(t, ok);
  const repo = createMemoryInstanceIdentityRepo();
  for (let i = 0; i < 2; i++) await make({ repo, url }).start();
  assert.equal(bodies.length, 2);
  const [a, b] = bodies.map((x) => x.body);
  assert.equal(a.instanceId, b.instanceId);
  assert.deepEqual([a.schema, a.product, a.version, a.installType, a.license], [1, 'ologicos', '1.2.3', 'docker', null]);
  assert.deepEqual(Object.keys(a.hardware).sort(), ['arch', 'cpuCount', 'cpuModel', 'memoryBytes', 'platform']);
  assert.ok(a.hardware.cpuCount > 0 && a.hardware.memoryBytes > 0);
  assert.equal((await repo.ensure()).lastResult, 'OK');
});

test('avec licence : la clé complète et son résumé sont transmis', async (t) => {
  const { url, bodies } = await fakeServer(t, ok);
  const licenseRepo = createMemoryLicenseRepo();
  await licenseRepo.save({ key: KEY });
  const license = { getStatus: () => ({ licenseId: 'id-1', licensedTier: 'pro', state: 'expired', expiresAt: '2026-01-01T00:00:00.000Z' }) };
  await make({ licenseRepo, license, url }).start();
  assert.deepEqual(bodies[0].body.license, { key: KEY, licenseId: 'id-1', tier: 'pro', state: 'expired', expiresAt: '2026-01-01T00:00:00.000Z' });
});

test('désactivé : aucun appel réseau, l’identifiant existe quand même', async () => {
  let calls = 0;
  const svc = make({ config: { licensingEnabled: false }, fetchImpl: async () => { calls++; } });
  await svc.start();
  assert.equal(calls, 0);
  const info = await svc.info();
  assert.ok(info.instanceId);
  assert.equal(info.checkin.enabled, false);
});

test('échec : reprises puis abandon ; code générique conservé, rien dans le journal', async (t) => {
  const { url, bodies } = await fakeServer(t, (_q, res) => res.writeHead(503).end());
  const logs = ['log', 'info', 'warn', 'error'].map((m) => t.mock.method(console, m, () => {}));
  const licenseRepo = createMemoryLicenseRepo();
  await licenseRepo.save({ key: KEY });
  const repo = createMemoryInstanceIdentityRepo();
  const svc = make({ repo, licenseRepo, url, retryDelaysMs: [5, 5] });
  t.after(() => svc.stop());
  await svc.start();
  for (let i = 0; i < 100 && bodies.length < 3; i++) await sleep(10);
  await sleep(40);
  assert.equal(bodies.length, 3);
  assert.equal((await repo.ensure()).lastResult, 'HTTP_503');
  assert.equal(logs.reduce((n, m) => n + m.mock.callCount(), 0), 0);
});

test('redirection refusée : la clé ne suit jamais vers un autre hôte', async (t) => {
  const other = await fakeServer(t, ok);
  const { url } = await fakeServer(t, (_q, res) => res.writeHead(307, { location: other.url }).end());
  const repo = createMemoryInstanceIdentityRepo();
  await make({ repo, url, retryDelaysMs: [] }).start();
  assert.equal(other.bodies.length, 0);
  assert.equal((await repo.ensure()).lastResult, 'NETWORK');
});

test('arrêt : la requête en cours est abandonnée et rien n’est plus écrit', async (t) => {
  const { url, bodies } = await fakeServer(t, () => {});
  const repo = createMemoryInstanceIdentityRepo();
  const svc = make({ repo, url });
  const done = svc.start();
  for (let i = 0; i < 100 && !bodies.length; i++) await sleep(10);
  svc.stop();
  await done;
  assert.equal((await repo.ensure()).lastResult, undefined);
});

const signed = (privateKey, o = {}) => {
  const body = b64urlEncode(JSON.stringify({
    licenseId: randomUUID(), licensedTo: 'Client', tier: 'pro', maxInstances: 25, features: [],
    issuedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, supportUntil: null, ...o,
  }));
  return `${KEY_PREFIX}.${body}.${b64urlEncode(sign(null, signingInput(body), privateKey))}`;
};

test('clé reçue en réponse : appliquée si valable et plus récente, sinon la clé en place reste', async (t) => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  let reply = null;
  const { url } = await fakeServer(t, (_q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(reply));
  const licenseRepo = createMemoryLicenseRepo();
  const license = createLicenseService({ repo: licenseRepo, countActiveInstances: async () => 0, publicKey });
  await license.load();
  const audits = [];
  const repo = createMemoryInstanceIdentityRepo();
  const receive = async (body) => {
    reply = body;
    const svc = make({ repo, licenseRepo, license, url, audit: (...a) => audits.push(a) });
    await svc.start();
    svc.stop();
    assert.equal((await repo.ensure()).lastResult, 'OK');
    return (await licenseRepo.get())?.key ?? null;
  };
  const current = signed(privateKey, { issuedAt: '2026-06-01T00:00:00.000Z' });

  assert.equal(await receive('pas du JSON'), null);
  assert.equal(await receive(JSON.stringify({ license: signed(generateKeyPairSync('ed25519').privateKey) })), null);
  assert.equal(await receive(JSON.stringify({ license: current })), current);
  assert.equal(license.getStatus().edition, 'pro');
  assert.equal(await receive(JSON.stringify({ license: signed(privateKey) })), current); // plus ancienne
  assert.equal(await receive(JSON.stringify({ license: signed(privateKey, { issuedAt: '2026-07-01T00:00:00.000Z', expiresAt: '2026-07-02T00:00:00.000Z' }) })), current); // expirée
  assert.equal(audits.length, 1);
  assert.equal(audits[0][1], 'license.activate');
});

test('envoi quotidien après celui du démarrage, jusqu’à l’arrêt', async (t) => {
  const { url, bodies } = await fakeServer(t, ok);
  const svc = make({ url, everyMs: 10 });
  t.after(() => svc.stop());
  await svc.start();
  for (let i = 0; i < 100 && bodies.length < 3; i++) await sleep(10);
  assert.ok(bodies.length >= 3);
  svc.stop();
  await sleep(30);
  const sent = bodies.length;
  await sleep(40);
  assert.equal(bodies.length, sent);
});
