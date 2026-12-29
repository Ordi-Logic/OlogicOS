import { overridePublicKeyForTests } from '../licensing/publicKey.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../licensing/format.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
overridePublicKeyForTests(publicKey.export({ type: 'spki', format: 'pem' }));
const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000', MODULES_DIR: mkdtempSync(path.join(tmpdir(), 'mods-')), SCHEDULER_ENABLED: 'false' });

const mint = (over = {}) => {
  const now = Date.now();
  const b = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'Clinique Saint-Charles', tier: 'pro', maxInstances: 25, features: ['auto-updater', 'report-builder'],
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 90 * 86_400_000).toISOString(), supportUntil: new Date(now + 365 * 86_400_000).toISOString(), ...over }));
  return `${KEY_PREFIX}.${b}.${b64urlEncode(sign(null, signingInput(b), privateKey))}`;
};

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  for (const [email, role] of [['admin@x.io', 'admin'], ['op@x.io', 'operator'], ['view@x.io', 'viewer']]) await repos.users.create({ email, passwordHash: pw, role });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const tokens = {};
  for (const [k, email] of [['admin', 'admin@x.io'], ['op', 'op@x.io'], ['view', 'view@x.io']]) tokens[k] = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  const call = (who, method, url, payload) => app.inject({ method, url, payload, headers: who ? { authorization: `Bearer ${tokens[who]}` } : {} });
  return { app, repos, call };
}

test('GET : authentifié (tout rôle), Community par défaut ; anonyme refusé', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  assert.equal((await call(null, 'GET', '/api/system/license')).statusCode, 401);
  for (const who of ['admin', 'op', 'view']) {
    const r = await call(who, 'GET', '/api/system/license');
    assert.equal(r.statusCode, 200);
    assert.deepEqual([r.json().edition, r.json().state, r.json().maxInstances, r.json().currentInstances], ['community', 'community', 5, 0]);
  }
});

test('identité : identifiant stable dans les réponses ; aucune annonce sans démarrage par le lanceur', async (t) => {
  const { app, repos, call } = await setup(); t.after(() => app.close());
  const first = (await call('view', 'GET', '/api/system/license')).json();
  assert.match(first.instanceId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(first.checkin, { enabled: true, lastCheckinAt: null, lastResult: null });
  const activated = (await call('admin', 'POST', '/api/system/license/activate', { key: mint() })).json();
  assert.equal(activated.instanceId, first.instanceId);
  assert.equal((await call('admin', 'DELETE', '/api/system/license')).json().instanceId, first.instanceId);
  assert.equal((await repos.instanceIdentity.ensure()).lastResult, undefined);
});

test('RBAC : activate / delete → admin uniquement', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  for (const [m, u, b] of [['POST', '/api/system/license/activate', { key: mint() }], ['DELETE', '/api/system/license']]) {
    assert.equal((await call(null, m, u, b)).statusCode, 401);
    for (const who of ['op', 'view']) assert.equal((await call(who, m, u, b)).statusCode, 403, `${m} ${who}`);
  }
});

test('activate : clé invalide/corrompue → 400 INVALID_LICENSE_SIGNATURE ; valide → appliquée à chaud ; audit sans clé ; delete → Community', async (t) => {
  const { app, repos, call } = await setup(); t.after(() => app.close());
  const good = mint();
  const forged = good.slice(0, -4) + 'AAAA';
  let r = await call('admin', 'POST', '/api/system/license/activate', { key: forged });
  assert.equal(r.statusCode, 400); assert.equal(r.json().error, 'INVALID_LICENSE_SIGNATURE');
  r = await call('admin', 'POST', '/api/system/license/activate', { key: 'pas une clé' });
  assert.equal(r.statusCode, 400); assert.equal(r.json().error, 'INVALID_LICENSE_FORMAT');

  r = await call('admin', 'POST', '/api/system/license/activate', { key: good });
  assert.equal(r.statusCode, 200);
  assert.deepEqual([r.json().edition, r.json().maxInstances, r.json().licensedTo, r.json().state], ['pro', 25, 'Clinique Saint-Charles', 'active']);
  assert.ok(!JSON.stringify(r.json()).includes(good));
  assert.equal((await call('view', 'GET', '/api/system/license')).json().edition, 'pro'); // sans redémarrage
  assert.ok(!JSON.stringify(repos.audit._all).includes(good.split('.')[1]));
  assert.ok(repos.audit._all.some((a) => a.action === 'license.activate' && a.outcome === 'success'));

  r = await call('admin', 'DELETE', '/api/system/license');
  assert.equal(r.json().edition, 'community');
  assert.equal((await repos.license.get()), null);
});

test('garde auto-updater : mode automatique refusé en Community (402), accepté avec la fonctionnalité', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  let r = await call('admin', 'PATCH', '/api/system/settings', { updater: { updateMode: 'auto-patch' } });
  assert.equal(r.statusCode, 402); assert.equal(r.json().error, 'LICENSE_FEATURE_REQUIRED'); assert.equal(r.json().feature, 'auto-updater');
  assert.equal((await call('admin', 'PATCH', '/api/system/settings', { updater: { updateMode: 'manual' } })).statusCode, 200);
  await call('admin', 'POST', '/api/system/license/activate', { key: mint() });
  assert.equal((await call('admin', 'PATCH', '/api/system/settings', { updater: { updateMode: 'auto-patch' } })).statusCode, 200);
});

test("service décoré sur l'application (app.license), sans licence → pas d'identifiant", async (t) => {
  const { app } = await setup(); t.after(() => app.close());
  assert.equal(typeof app.license.getStatus, 'function');
  assert.equal(app.license.getStatus().licenseId, null);
});
