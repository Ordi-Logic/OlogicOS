// Fonctionnalités de licence appliquées par les modules réels et le hub d'intégrations : 402 en Community, accès avec la fonctionnalité,
// et jamais d'effet sur la lecture ni sur la supervision existante.
import { overridePublicKeyForTests } from './publicKey.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { KEY_PREFIX, b64urlEncode, signingInput } from './format.js';
import { hasModule } from '../test-module-paths.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
overridePublicKeyForTests(publicKey.export({ type: 'spki', format: 'pem' }));
const mint = (features) => {
  const now = Date.now();
  const b = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'T', tier: 'pro', maxInstances: 25, features,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 86_400_000).toISOString(), supportUntil: null }));
  return `${KEY_PREFIX}.${b}.${b64urlEncode(sign(null, signingInput(b), privateKey))}`;
};

async function setup() {
  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false' }); // modules réels
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const token = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@x.io', password: 'correct-horse' } })).json().accessToken;
  const call = (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  return { app, call };
}

const GATED = [
  ['report-builder', 'POST', '/api/modules/report-builder/instances/x/templates', { name: 'n' }],
  ['report-builder', 'POST', '/api/modules/report-builder/instances/x/templates/t/generate', {}],
  ['report-builder', 'POST', '/api/modules/report-builder/instances/x/preview', { template: {} }],
  ['report-builder', 'POST', '/api/modules/report-builder/instances/x/presets/p/clone', {}],
].filter(([, , url]) => hasModule(url.split('/')[3]));

test('modules : fonctionnalités réservées → 402 LICENSE_FEATURE_REQUIRED en Community ; lectures et suppressions intactes', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  for (const [feature, m, u, b] of GATED) {
    const r = await call(m, u, b);
    assert.equal(r.statusCode, 402, `${m} ${u}`);
    assert.deepEqual([r.json().error, r.json().feature, r.json().edition], ['LICENSE_FEATURE_REQUIRED', feature, 'community']);
  }
  // Lecture : jamais bloquée par la licence (la garde d'escalade d'incident-center est testée dans incident-center-http.test.js).
  assert.notEqual((await call('GET', '/api/modules/report-builder/instances/x/templates')).statusCode, 402);
});

test('copilot : disponible en Community (aucune garde de licence)', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  assert.notEqual((await call('POST', '/api/modules/ologicos-copilot/instances/x/chat', { message: 'bonjour' })).statusCode, 402);
});

test('modules : avec la fonctionnalité, la garde laisse passer ', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  assert.equal((await call('POST', '/api/system/license/activate', { key: mint(['report-builder']) })).statusCode, 200);
  for (const [feature, m, u, b] of GATED) {
    const r = await call(m, u, b);
    assert.notEqual(r.statusCode, 402, `${u} → ${r.statusCode}`);
  }
});

test('hub d\'intégrations : stockage distant (s3, google-drive, sftp) → integrations-pro ; notifications libres', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  for (const driver of ['s3', 'google-drive', 'sftp']) {
    const r = await call('POST', '/api/system/integrations', { name: `d-${driver}`, driver, config: {} });
    assert.equal(r.statusCode, 402, driver); assert.equal(r.json().feature, 'integrations-pro');
  }
  const free = await call('POST', '/api/system/integrations', { name: 'Hook', driver: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/abc' } });
  assert.equal(free.statusCode, 201);
  await call('POST', '/api/system/license/activate', { key: mint(['integrations-pro']) });
  assert.notEqual((await call('POST', '/api/system/integrations', { name: 's', driver: 's3', config: {} })).statusCode, 402);
});
