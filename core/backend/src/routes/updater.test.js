import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000', MODULES_DIR: mkdtempSync(path.join(tmpdir(), 'mods-')), SCHEDULER_ENABLED: 'false' });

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

test('RBAC : toutes les routes /api/system/updater/* → admin uniquement', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  const routes = [['GET', '/api/system/updater/status'], ['POST', '/api/system/updater/check'], ['POST', '/api/system/updater/apply', {}], ['GET', '/api/system/updater/history']];
  for (const [m, u, p] of routes) {
    assert.equal((await call(null, m, u, p)).statusCode, 401, `${m} ${u} anonyme`);
    for (const who of ['op', 'view']) assert.equal((await call(who, m, u, p)).statusCode, 403, `${m} ${u} ${who}`);
  }
  const st = await call('admin', 'GET', '/api/system/updater/status');
  assert.equal(st.statusCode, 200);
  assert.match(st.json().currentVersion, /^\d+\.\d+\.\d+/);
  assert.equal((await call('admin', 'GET', '/api/system/updater/history')).json().length, 0);
});

test('apply : tag invalide refusé (400) sans appel réseau', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  const r = await call('admin', 'POST', '/api/system/updater/apply', { targetTag: 'v1.0.0; rm -rf /' });
  assert.equal(r.statusCode, 400); assert.equal(r.json().error, 'TAG_INVALID');
});

test('réglages : défauts, jeton GitHub chiffré/masqué, abandonné si le dépôt change, validation du dépôt', async (t) => {
  const { app, repos, call } = await setup(); t.after(() => app.close());
  const v0 = (await call('admin', 'GET', '/api/system/settings')).json().settings.updater;
  assert.deepEqual({ ...v0, githubToken: '' }, { enabled: true, githubRepo: 'Ordi-Logic/OlogicOS', releaseChannel: 'stable', checkIntervalHours: 6, updateMode: 'manual', maintenanceWindow: { enabled: true, startHour: 2, endHour: 5 }, backupBeforeUpdate: true, githubToken: '' });

  const p = await call('admin', 'PATCH', '/api/system/settings', { updater: { githubToken: 'ghp_SECRETVALUE', updateMode: 'auto-patch' } });
  assert.equal(p.statusCode, 200);
  assert.equal(p.json().settings.updater.githubToken, '********');
  assert.ok(!JSON.stringify(p.json()).includes('ghp_SECRETVALUE'));
  const stored = await repos.settings.get();
  assert.ok(stored.secrets.githubToken.ct && !JSON.stringify(stored).includes('ghp_SECRETVALUE')); // AES-256-GCM {v, iv, tag, ct}
  assert.equal(app.systemSettings.getGithubToken(), 'ghp_SECRETVALUE');
  assert.ok(!JSON.stringify((await call('admin', 'GET', '/api/system/updater/status')).json()).includes('ghp_'));

  // Renvoyer le masque ne change rien ; changer de dépôt abandonne l'ancien jeton.
  await call('admin', 'PATCH', '/api/system/settings', { updater: { githubToken: '********' } });
  assert.equal(app.systemSettings.getGithubToken(), 'ghp_SECRETVALUE');
  await call('admin', 'PATCH', '/api/system/settings', { updater: { githubRepo: 'other/repo' } });
  assert.equal(app.systemSettings.getGithubToken(), null);

  for (const bad of [{ githubRepo: 'pas un depot' }, { githubRepo: '../../etc' }, { checkIntervalHours: 0 }, { checkIntervalHours: 169 }, { updateMode: 'yolo' }, { releaseChannel: 'nightly' }, { maintenanceWindow: { startHour: 24 } }]) {
    assert.equal((await call('admin', 'PATCH', '/api/system/settings', { updater: bad })).statusCode, 400, JSON.stringify(bad));
  }
});
