// Non-régression : la garde JWT / RBAC décide sur la route RÉSOLUE. Le routeur décode les %xx avant de router,
// une garde fondée sur `req.url` brut laissait donc passer `/%61pi/...` sans authentification.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dc from 'node:diagnostics_channel';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from './password.js';
import { memoryRepos } from '../test-helpers.js';
import { needs } from '../test-module-paths.js';

const PASSWORD = 'correct horse battery staple';

async function build() {
  const routes = [];
  const onInit = ({ fastify }) => fastify.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) routes.push({ method, url: r.url });
  });
  dc.subscribe('fastify.initialization', onInit);
  const config = loadConfig({ JWT_SECRET: 'j'.repeat(48), MASTER_ENCRYPTION_KEY: 'a'.repeat(64), LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false', FRONTEND_DIR: '/nonexistent' });
  const crypto = createCrypto({ masterKey: config.masterKey, masterKeyId: 'k1' });
  const repos = memoryRepos();
  let app;
  try { app = await buildServer({ withDb: false, repos, crypto, config }); await app.ready(); }
  finally { dc.unsubscribe('fastify.initialization', onInit); }
  return { app, repos, routes };
}

const concrete = (url) => url.replace(/:[A-Za-z]+/g, 'x1').replace(/\*/g, 'x1');
const variants = (path) => [
  path.replace('/api', '/%61pi'), path.replace('/api', '/a%70i'), path.replace('/api', '/ap%69'), path.replace('/api', '/%61%70%69'),
];

test('aucune route /api protégée n\'est atteignable sans jeton via un chemin encodé', async (t) => {
  const { app, routes } = await build();
  t.after(() => app.close());
  const open = (r) => ['/api/health', '/api/health/active', '/api/node', '/api/auth/login', '/api/auth/login/2fa', '/api/auth/login/2fa/duo', '/api/auth/login/2fa/duo/status', '/api/auth/refresh', '/api/auth/logout', '/api/auth/providers', '/api/auth/password/options', '/api/auth/password/forgot', '/api/auth/password/reset', '/api/auth/password/reset/check', '/api/extension/v1/pair'].includes(r.url) // appairage : le code à usage unique fait foi
    || /^\/api\/auth\/oidc\/:id\/(start|callback)$/.test(r.url)
    || r.url === '/api/idp/forward/verify/:clientId' // forward-auth : authentifié par son propre cookie
    || r.url.startsWith('/api/system/setup/') || app.modulePublicRoutes.has(`${r.method} ${r.url}`);
  const guarded = routes.filter((r) => r.url.startsWith('/api/') && !open(r) && !['OPTIONS'].includes(r.method));
  assert.ok(guarded.length > 200, `trop peu de routes découvertes (${guarded.length}) : le balayage ne prouve rien`);
  const leaks = [];
  for (const r of guarded) {
    for (const url of variants(concrete(r.url))) {
      const res = await app.inject({ method: r.method, url });
      // 503 : module en erreur de chargement (pas de base en test), aucune logique atteinte.
      if (![401, 503].includes(res.statusCode)) leaks.push(`${r.method} ${url} → ${res.statusCode}`);
    }
  }
  assert.deepEqual(leaks.slice(0, 15), [], `${leaks.length} contournement(s)`);
});

test('RBAC modules : un viewer reste en lecture seule et allowedModules tient avec un chemin encodé', needs('custom-charts', 'opnsense', 'ping-monitor'), async (t) => {
  const { app, repos } = await build();
  t.after(() => app.close());
  await repos.users.create({ email: 'v@x.test', role: 'viewer', passwordHash: await hashPassword(PASSWORD) });
  await repos.users.create({ email: 'o@x.test', role: 'operator', allowedModules: ['ping-monitor'], passwordHash: await hashPassword(PASSWORD) });
  const tokenOf = async (email) => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } })).json().accessToken;
  const call = async (email, method, url) => app.inject({ method, url, headers: { authorization: `Bearer ${await tokenOf(email)}` }, payload: method === 'GET' ? undefined : {} });
  for (const url of ['/api/modules/custom-charts/catalog', '/%61pi/modules/custom-charts/catalog', '/api/modules/custom%2Dcharts/catalog', '/api/%6Dodules/custom-charts/catalog']) {
    assert.equal((await call('o@x.test', 'GET', url)).statusCode, 403, `operator restreint : ${url}`);
  }
  for (const url of ['/api/modules/opnsense/test-connection', '/%61pi/modules/opnsense/test-connection', '/api/%6Dodules/opnsense/test-connection']) {
    const res = await call('v@x.test', 'POST', url);
    assert.equal(res.statusCode, 403, `viewer : ${url}`);
    assert.equal(res.json().message, 'lecture seule', `viewer arrêté par le RBAC cœur : ${url}`);
  }
});
