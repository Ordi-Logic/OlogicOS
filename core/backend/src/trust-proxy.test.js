// Derrière un reverse proxy, l'IP cliente (plafonds de connexion, audit) n'est lue dans X-Forwarded-For que sur réglage explicite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { memoryRepos } from './test-helpers.js';

async function ipSeen(env, remoteAddress, xff) {
  const app = await buildServer({ withDb: false, repos: memoryRepos(), crypto: createCrypto({ masterKey: 'a'.repeat(64) }),
    config: loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', ...env }) });
  app.get('/probe-ip', (req) => ({ ip: req.ip }));
  const r = await app.inject({ url: '/probe-ip', remoteAddress, headers: { 'x-forwarded-for': xff } });
  await app.close();
  return r.json().ip;
}

test('par défaut : X-Forwarded-For est ignoré', async () => {
  assert.equal(await ipSeen({}, '10.0.0.2', '203.0.113.7'), '10.0.0.2');
});
test('TRUST_PROXY=1 : un seul saut de confiance, le reste de l\'en-tête n\'est pas cru', async () => {
  assert.equal(await ipSeen({ TRUST_PROXY: '1' }, '10.0.0.2', '6.6.6.6, 203.0.113.7'), '203.0.113.7');
  assert.equal(await ipSeen({ TRUST_PROXY: 'true' }, '10.0.0.2', '6.6.6.6, 203.0.113.7'), '203.0.113.7');
});
test('TRUST_PROXY=<adresses> : en-tête cru seulement depuis ces adresses', async () => {
  assert.equal(await ipSeen({ TRUST_PROXY: '10.0.0.2/32' }, '10.0.0.2', '203.0.113.7'), '203.0.113.7');
  assert.equal(await ipSeen({ TRUST_PROXY: '10.0.0.2/32' }, '10.0.0.9', '203.0.113.7'), '10.0.0.9');
});
