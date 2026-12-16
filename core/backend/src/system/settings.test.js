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

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000', MODULES_DIR: mkdtempSync(path.join(tmpdir(), 'mods-')), SCHEDULER_ENABLED: 'true', JITTER_MAX_MS: '1' });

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

test('RBAC : /api/system/settings, notify-test, audit, db-stats, mcp-tools → admin uniquement', async () => {
  const { app, call } = await setup();
  const routes = [['GET', '/api/system/settings'], ['PATCH', '/api/system/settings', { scheduler: { maxConcurrentJobs: 3 } }], ['POST', '/api/system/notify-test'],
    ['GET', '/api/system/audit'], ['GET', '/api/system/db-stats'], ['GET', '/api/system/mcp-tools']];
  for (const [m, u, p] of routes) {
    assert.equal((await call(null, m, u, p)).statusCode, 401, `${m} ${u} anonyme`);
    for (const who of ['op', 'view']) assert.equal((await call(who, m, u, p)).statusCode, 403, `${m} ${u} ${who}`);
  }
  assert.equal((await call('admin', 'GET', '/api/system/settings')).statusCode, 200);
  await app.close();
});

test('repli sur l\'environnement puis surcharge validée, retour au défaut avec null', async () => {
  const { app, call } = await setup();
  const v0 = (await call('admin', 'GET', '/api/system/settings')).json();
  assert.equal(v0.settings.scheduler.maxConcurrentJobs, 12);
  assert.equal(v0.settings.general.timezone, 'America/Toronto');
  const r = await call('admin', 'PATCH', '/api/system/settings', { scheduler: { maxConcurrentJobs: 2 }, general: { instanceName: 'OlogicOS — NOC' } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().settings.scheduler.maxConcurrentJobs, 2);
  assert.equal(r.json().rev, 1);
  for (const bad of [{ scheduler: { maxConcurrentJobs: 0 } }, { scheduler: { maxConcurrentJobs: 999 } }, { general: { timezone: 'Mars/Phobos' } }, { security: { sessionDurationHours: 0 } }, { security: { allowPublicSignup: true } }, { unknown: {} }]) {
    assert.equal((await call('admin', 'PATCH', '/api/system/settings', bad)).statusCode, 400, JSON.stringify(bad));
  }
  const back = await call('admin', 'PATCH', '/api/system/settings', { scheduler: { maxConcurrentJobs: null } });
  assert.equal(back.json().settings.scheduler.maxConcurrentJobs, 12);
  await app.close();
});

test('rechargement à chaud : le limiteur du scheduler change sans redémarrage', async () => {
  const { app, call } = await setup();
  const sched = app.modules.scheduler;
  assert.equal(sched.getTuning().maxConcurrentJobs, 12);
  await call('admin', 'PATCH', '/api/system/settings', { scheduler: { maxConcurrentJobs: 3, breakerEnabled: false, breakerFailures: 5 } });
  assert.deepEqual({ ...sched.getTuning() }, { maxConcurrentJobs: 3, jobTimeoutMs: 60000, failuresBeforeDown: 5, breakerEnabled: false, protocolLimits: { ssh: 4, snmp: 6, http: 8, db: 6 } });
  assert.equal((await call('op', 'GET', '/api/system/scheduler-stats')).json().limiter.maxGlobal, 3, 'visible dans les stats');
  await app.close();
});

test('politique de mot de passe dynamique appliquée à la création', async () => {
  const { app, call } = await setup();
  await call('admin', 'PATCH', '/api/system/settings', { security: { passwordPolicy: { minLength: 12, requireDigit: true } } });
  const r = await call('admin', 'POST', '/api/system/users', { email: 'p@x.io', password: 'longenoughpass', role: 'viewer' });
  assert.deepEqual(r.json().details, ['digit']);
  assert.equal((await call('admin', 'POST', '/api/system/users', { email: 'p@x.io', password: 'longenough-pass1', role: 'viewer' })).statusCode, 201);
  await app.close();
});

test('notifications : URL chiffrée, masquée, SSRF refusé, abandonnée si le canal change', async () => {
  const { app, repos, call } = await setup();
  const url = 'https://discord.example/api/webhooks/123/SECRET-TOKEN';
  const ok = await call('admin', 'PATCH', '/api/system/settings', { notifications: { enabled: true, channel: 'discord', url } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().settings.notifications.url, '********');
  const raw = JSON.stringify(await repos.settings.get());
  assert.ok(!raw.includes('SECRET-TOKEN'), 'jamais en clair en base');
  assert.ok(!(await call('admin', 'GET', '/api/system/settings')).body.includes('SECRET-TOKEN'));
  for (const u of ['http://169.254.169.254/latest', 'ftp://x/y', 'https://user:pw@h/x', 'pas une url']) {
    assert.equal((await call('admin', 'PATCH', '/api/system/settings', { notifications: { url: u } })).statusCode, 400, u);
  }
  // changement de canal sans nouvelle URL : l'ancien secret n'est pas réutilisé (et un canal activé exige une URL)
  const sw = await call('admin', 'PATCH', '/api/system/settings', { notifications: { channel: 'slack' } });
  assert.equal(sw.statusCode, 400);
  assert.equal(sw.json().error, 'url_required');
  assert.equal((await call('admin', 'GET', '/api/system/settings')).json().settings.notifications.channel, 'discord', 'rien d\'appliqué en cas d\'erreur');
  // les audits ne contiennent aucun secret
  assert.ok(!JSON.stringify(repos.audit._all).includes('SECRET-TOKEN'));
  await app.close();
});

test('notify-test : échec générique sans fuite quand non configuré', async () => {
  const { app, call } = await setup();
  const r = await call('admin', 'POST', '/api/system/notify-test');
  assert.equal(r.statusCode, 502);
  assert.equal(r.json().code, 'NOT_CONFIGURED');
  await app.close();
});

test('audit : connexions et modifications consultables par l\'admin, filtrées par action', async () => {
  const { app, call } = await setup();
  await call('admin', 'PATCH', '/api/system/settings', { general: { instanceName: 'X' } });
  const rows = (await call('admin', 'GET', '/api/system/audit?action=settings')).json();
  assert.ok(rows.length >= 1 && rows.every((r) => r.action.startsWith('settings')));
  const all = (await call('admin', 'GET', '/api/system/audit')).json();
  assert.ok(all.some((r) => r.action === 'auth.login.success'));
  await app.close();
});

test('GET /api/system/performance : admin uniquement, télémétrie sans donnée sensible', async () => {
  const { app, call } = await setup();
  assert.equal((await call('op', 'GET', '/api/system/performance')).statusCode, 403);
  const r = await call('admin', 'GET', '/api/system/performance');
  assert.equal(r.statusCode, 200);
  const j = r.json();
  assert.ok(j.node.current.rssMB > 0 && 'p99' in j.node.current.lagMs);
  assert.ok(j.scheduler.workers.max >= 1 && j.scheduler.protocols.ssh.max === 4);
  await app.close();
});

test('simulateur de charge : admin uniquement, bornes, audit, arrêt', async () => {
  const { app, call } = await setup();
  assert.equal((await call('op', 'POST', '/api/system/performance/simulate', { instances: 50 })).statusCode, 403);
  assert.equal((await call('admin', 'POST', '/api/system/performance/simulate', { instances: 5000 })).statusCode, 400);
  const ok = await call('admin', 'POST', '/api/system/performance/simulate', { instances: 20, durationSec: 30 });
  assert.equal(ok.statusCode, 202);
  assert.equal((await call('admin', 'POST', '/api/system/performance/simulate', { instances: 20 })).statusCode, 409);
  assert.equal((await call('admin', 'GET', '/api/system/performance/simulation')).json().state, 'running');
  const stop = await call('admin', 'DELETE', '/api/system/performance/simulate');
  assert.equal(stop.json().result.reason, 'stopped');
  assert.equal((await call('admin', 'GET', '/api/system/performance/simulation')).json().state, 'idle');
  await app.close();
});

test('limites par protocole : validées, appliquées à chaud, retour au défaut avec null', async () => {
  const { app, call } = await setup();
  const sched = app.modules.scheduler;
  assert.equal((await call('admin', 'PATCH', '/api/system/settings', { scheduler: { protocolLimits: { ssh: 0 } } })).statusCode, 400);
  assert.equal((await call('admin', 'PATCH', '/api/system/settings', { scheduler: { protocolLimits: { ftp: 3 } } })).statusCode, 400);
  const r = await call('admin', 'PATCH', '/api/system/settings', { scheduler: { protocolLimits: { ssh: 2 } } });
  assert.equal(r.statusCode, 200);
  assert.equal(sched.getTuning().protocolLimits.ssh, 2);
  assert.equal(sched.getTuning().protocolLimits.http, 8);
  assert.equal((await call('op', 'GET', '/api/system/scheduler-stats')).json().limiter.protocols.ssh.max, 2);
  await call('admin', 'PATCH', '/api/system/settings', { scheduler: { protocolLimits: null } });
  assert.equal(sched.getTuning().protocolLimits.ssh, 4);
  await app.close();
});

test('modules masqués : réglage admin, validé, reflété à chaud dans GET /api/modules', async () => {
  const { app, call } = await setup();
  app.modules.registry.set('demo', { moduleId: 'demo', status: 'loaded', error: null, manifest: { version: '1.0.0' } });
  const demo = async () => (await call('view', 'GET', '/api/modules')).json().find((m) => m.id === 'demo');
  assert.equal((await demo()).hidden, false);
  assert.equal((await call('admin', 'PATCH', '/api/system/settings', { modules: { hidden: ['demo'] } })).statusCode, 200);
  assert.equal((await demo()).hidden, true);
  assert.equal((await call('admin', 'PATCH', '/api/system/settings', { modules: { hidden: ['../x'] } })).statusCode, 400);
  assert.equal((await call('op', 'PATCH', '/api/system/settings', { modules: { hidden: [] } })).statusCode, 403);
  assert.equal((await call('admin', 'PATCH', '/api/system/settings', { modules: { hidden: [] } })).statusCode, 200);
  assert.equal((await demo()).hidden, false);
  await app.close();
});
