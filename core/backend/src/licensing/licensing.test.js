import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { KEY_PREFIX, b64urlEncode, signingInput, verifyLicenseKey, decodeUnverified } from './format.js';
import { createLicenseService } from './service.js';
import { resolvePublicKey } from './publicKey.js';
import { createMemoryLicenseRepo } from '../repos/license.js';
import { createInstancesService } from '../instances/service.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const DAY = 86_400_000;
const T0 = Date.parse('2026-06-01T00:00:00Z');

function mint(over = {}, key = privateKey) {
  const payload = { licenseId: randomUUID(), licensedTo: 'Clinique Saint-Charles', tier: 'pro', maxInstances: 25, features: ['report-builder', 'auto-updater'],
    issuedAt: new Date(T0).toISOString(), expiresAt: new Date(T0 + 30 * DAY).toISOString(), supportUntil: new Date(T0 + 365 * DAY).toISOString(), ...over };
  const b = b64urlEncode(JSON.stringify(payload));
  return `${KEY_PREFIX}.${b}.${b64urlEncode(sign(null, signingInput(b), key))}`;
}

function svc({ now = T0, count = 0, repo = createMemoryLicenseRepo() } = {}) {
  const clock = { t: now, count };
  const s = createLicenseService({ repo, countActiveInstances: async () => clock.count, publicKey, now: () => clock.t, log: { warn() {}, error() {} } });
  return { s, clock, repo };
}

test('clé valide : payload normalisé ; décodage non vérifié identique', () => {
  const k = mint();
  const p = verifyLicenseKey(k, publicKey);
  assert.equal(p.tier, 'pro'); assert.equal(p.maxInstances, 25);
  assert.equal(decodeUnverified(k).licenseId, p.licenseId);
});

test('rejets : signature altérée, payload altéré, mauvaise clé, mauvais préfixe, trop longue, features inconnues écartées', () => {
  const k = mint();
  const [pre, pay, sig] = k.split('.');
  const tamper = b64urlEncode(JSON.stringify({ ...JSON.parse(Buffer.from(pay, 'base64url')), maxInstances: -1 }));
  for (const bad of [`${pre}.${tamper}.${sig}`, `${pre}.${pay}.${(sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)}`, mint({}, other.privateKey)]) {
    assert.throws(() => verifyLicenseKey(bad, publicKey), { code: 'INVALID_LICENSE_SIGNATURE' });
  }
  assert.throws(() => verifyLicenseKey(`OLOGIC-V2.${pay}.${sig}`, publicKey), { code: 'INVALID_LICENSE_FORMAT' });
  assert.throws(() => verifyLicenseKey('x'.repeat(5000), publicKey), { code: 'INVALID_LICENSE_FORMAT' });
  assert.throws(() => verifyLicenseKey(null, publicKey), { code: 'INVALID_LICENSE_FORMAT' });
  assert.throws(() => verifyLicenseKey(k, null), { code: 'INVALID_LICENSE_SIGNATURE' });
  assert.throws(() => verifyLicenseKey(mint({ tier: 'gold' }), publicKey), { code: 'INVALID_LICENSE_FORMAT' });
  assert.throws(() => verifyLicenseKey(mint({ maxInstances: 0 }), publicKey), { code: 'INVALID_LICENSE_FORMAT' });
  assert.deepEqual(verifyLicenseKey(mint({ features: ['report-builder', 'nope'] }), publicKey).features, ['report-builder']);
});

test('clé publique : PEM et DER base64 acceptés, valeur invalide = null', () => {
  assert.ok(resolvePublicKey(publicKey.export({ type: 'spki', format: 'pem' })));
  assert.ok(resolvePublicKey(publicKey.export({ type: 'spki', format: 'der' }).toString('base64')));
  assert.equal(resolvePublicKey('garbage'), null);
});

test('clé publique : la variable OLOGICOS_LICENSE_PUBLIC_KEY ne remplace jamais la clé officielle', (t) => {
  const official = resolvePublicKey().export({ type: 'spki', format: 'pem' });
  process.env.OLOGICOS_LICENSE_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' });
  t.after(() => { delete process.env.OLOGICOS_LICENSE_PUBLIC_KEY; });
  assert.equal(resolvePublicKey().export({ type: 'spki', format: 'pem' }), official);
  assert.notEqual(official, process.env.OLOGICOS_LICENSE_PUBLIC_KEY);
});

test('Community par défaut : 5 instances, aucune fonctionnalité', async () => {
  const { s, clock } = svc();
  await s.load();
  const st = s.getStatus();
  assert.equal(st.edition, 'community'); assert.equal(st.state, 'community'); assert.equal(st.maxInstances, 5);
  assert.equal(s.hasFeature('report-builder'), false);
  clock.count = 4; assert.equal((await s.canAddInstance()).ok, true);
  clock.count = 5; const q = await s.canAddInstance();
  assert.deepEqual([q.ok, q.limit, q.current, q.edition], [false, 5, 5, 'community']);
});

test('matrice d\'états aux bornes : active → grâce 14 j (droits conservés) → expirée (Community)', async () => {
  const { s, clock } = svc({ count: 10 });
  await s.load();
  await s.activate(mint(), { _id: 'u1' });
  const exp = T0 + 30 * DAY;
  const at = async (t) => { clock.t = t; return s.getStatus(); };
  let st = await at(exp - DAY);
  assert.deepEqual([st.state, st.edition, st.daysRemaining], ['active', 'pro', 1]);
  st = await at(exp);
  assert.deepEqual([st.state, st.edition, st.maxInstances, st.graceDaysRemaining], ['grace_period', 'pro', 25, 14]);
  assert.ok(s.hasFeature('auto-updater'));
  st = await at(exp + 14 * DAY - 1);
  assert.equal(st.state, 'grace_period');
  st = await at(exp + 14 * DAY);
  assert.deepEqual([st.state, st.edition, st.maxInstances, st.features.length], ['expired', 'community', 5, 0]);
  assert.equal(st.licensedTo, 'Clinique Saint-Charles'); // l'historique reste visible
  assert.equal((await s.canAddInstance()).ok, false); // 10 existantes > 5 : jamais retirées, seulement plus d'ajout
});

test('perpétuelle, illimitée ; retrait → Community ; clé expirée hors grâce refusée ; recul d\'horloge sans effet', async () => {
  const { s, clock } = svc({ count: 500 });
  await s.load();
  await s.activate(mint({ tier: 'enterprise', maxInstances: -1, expiresAt: null }), null);
  clock.t = T0 + 5000 * DAY;
  assert.deepEqual([s.getStatus().state, (await s.canAddInstance()).ok], ['active', true]);
  await s.deactivate();
  assert.equal(s.getStatus().edition, 'community');
  clock.t = T0;
  await assert.rejects(s.activate(mint({ expiresAt: new Date(T0 - 20 * DAY).toISOString() }), null), { code: 'LICENSE_EXPIRED' });
  await s.activate(mint(), null);
  clock.t = T0 + 45 * DAY; await s.touch();
  assert.equal(s.getStatus().state, 'expired');
  clock.t = T0; // recul d'horloge
  assert.equal(s.getStatus().state, 'expired');
});

test('persistance : rechargement revérifie la signature ; clé falsifiée en base → Community', async () => {
  const { s, repo } = svc();
  await s.load(); await s.activate(mint(), null);
  const again = svc({ repo }).s; await again.load();
  assert.equal(again.getStatus().edition, 'pro');
  const doc = await repo.get(); await repo.save({ ...doc, key: doc.key.slice(0, -3) + 'AAA' });
  const tampered = svc({ repo }).s; await tampered.load();
  assert.equal(tampered.getStatus().edition, 'community');
});

test('quota dans le service d\'instances : 402 LICENSE_INSTANCE_LIMIT_REACHED, singleton exempté, désactiver jamais bloqué', async () => {
  const { s, clock } = svc();
  await s.load();
  const store = [];
  const repo = {
    newId: () => `i${store.length + 1}`, insert: async (d) => { store.push(d); clock.count = store.filter((i) => i.enabled !== false && i.moduleId !== 'solo').length; },
    findById: async (id) => store.find((i) => i._id === id) ?? null, findByName: async (m, n) => store.find((i) => i.moduleId === m && i.name === n) ?? null,
    list: async (f = {}) => store.filter((i) => !f.moduleId || i.moduleId === f.moduleId), update: async (id, { set }) => { const i = store.find((x) => x._id === id); Object.assign(i, set); clock.count = store.filter((x) => x.enabled !== false && x.moduleId !== 'solo').length; return i; },
    delete: async () => {},
  };
  const registry = new Map([
    ['m', { status: 'loaded', manifest: { id: 'm', instanceConfig: { schema: [] } } }],
    ['solo', { status: 'loaded', manifest: { id: 'solo', singleton: true, instanceConfig: { schema: [] } } }],
  ]);
  const service = createInstancesService({ instances: repo, crypto: {}, registry, license: s });
  await Promise.all([1, 2, 3, 4, 5].map((n) => service.create('m', { name: `n${n}` })));
  await assert.rejects(service.create('m', { name: 'n6' }), (e) => e.statusCode === 402 && e.code === 'LICENSE_INSTANCE_LIMIT_REACHED' && e.license.limit === 5 && e.license.edition === 'community');
  await service.create('solo', { name: 'solo' }); // semé par le système : jamais bloqué
  const first = store[0]._id;
  await service.update(first, { enabled: false });
  await service.create('m', { name: 'n6' }); // une place libérée
  await assert.rejects(service.update(first, { enabled: true }), { code: 'LICENSE_INSTANCE_LIMIT_REACHED' });
});

test('façade module : lecture seule, sans clé', async () => {
  const { s } = svc(); await s.load(); await s.activate(mint(), null);
  const f = s.forModule();
  assert.deepEqual(Object.keys(f).sort(), ['canAddInstance', 'getStatus', 'hasFeature']);
  assert.ok(Object.isFrozen(f));
  assert.ok(!JSON.stringify(f.getStatus()).includes(KEY_PREFIX));
});

test('la mémorisation de la date ne réécrit jamais la clé : activation ou retrait pendant `touch`', async () => {
  const oldKey = mint(); const newKey = mint({ issuedAt: new Date(T0 + DAY).toISOString(), maxInstances: 50 });
  for (const [change, expected] of [[(s) => s.activate(newKey, null), newKey], [(s) => s.deactivate(), undefined]]) {
    const repo = createMemoryLicenseRepo();
    const { s, clock } = svc({ repo });
    await s.activate(oldKey, null);
    // `get` lent : l'état est modifié entre la lecture et l'écriture de `touch`.
    const get = repo.get; let release; const gate = new Promise((r) => { release = r; });
    repo.get = async () => { const doc = await get(); await gate; return doc; };
    clock.t += DAY;
    const touching = s.touch();
    await change(s);
    release(); await touching;
    const doc = await get();
    assert.equal(doc?.key, expected);
  }
});

test('la date observée est mémorisée et ne recule pas', async () => {
  const { s, clock, repo } = svc();
  await s.activate(mint(), null);
  clock.t += DAY; await s.touch();
  assert.equal((await repo.get()).lastSeenAt, T0 + DAY);
  clock.t -= 2 * DAY; await s.touch();
  assert.equal((await repo.get()).lastSeenAt, T0 + DAY);
});
