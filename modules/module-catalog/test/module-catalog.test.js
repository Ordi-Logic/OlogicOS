// Module Catalogue sur le vrai chargeur : droits (REST et MCP), permission réservée aux modules du cœur, événements relayés.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';

const REAL = fileURLToPath(new URL('..', import.meta.url));
const SHA = 'a'.repeat(40);
const source = {
  read: async () => ['homelab', 'pro', 'enterprise'].map((edition) => ({ edition, repo: `o/${edition}`, sha: SHA, error: null, checkedAt: new Date(), modules: edition === 'homelab' ? [{ id: 'nouveau', name: { fr: 'Nouveau', en: 'New' }, description: { fr: 'Météo', en: 'Weather' }, version: '1.0.0', category: 'x', minCoreVersion: null, singleton: false, interactions: [], dependencies: [], tree: 'b'.repeat(40) }] : [] })),
};

async function boot(t, root = 'modules') {
  const dir = mkdtempSync(path.join(tmpdir(), 'mc-')); mkdirSync(path.join(dir, root)); cpSync(REAL, path.join(dir, root, 'module-catalog'), { recursive: true });
  const repos = memoryRepos();
  for (const role of ['admin', 'operator', 'viewer']) await repos.users.create({ email: `${role}@x.io`, passwordHash: await hashPassword('motdepasse-1234'), role });
  const config = { ...loadConfig({ JWT_SECRET: 'x'.repeat(40), MASTER_ENCRYPTION_KEY: 'e'.repeat(64), LOG_LEVEL: 'silent', DEPLOYMENT_MODE: 'docker', MODULES_DIR: path.join(dir, root) }), moduleCatalogOptions: { source, dataDir: dir, rootDir: dir }, schedulerEnabled: false };
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  t.after(() => app.close());
  const tokens = {};
  const login = async (role) => tokens[role] ??= (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${role}@x.io`, password: 'motdepasse-1234' } })).json().accessToken;
  const call = async (role, method, url, payload) => { const r = await app.inject({ method, url: `/api/modules/module-catalog${url}`, headers: { authorization: `Bearer ${await login(role)}` }, ...(payload ? { payload } : {}) }); return { status: r.statusCode, body: r.json() }; };
  return { app, call, repos };
}
const rt = (app) => app.modules.toolRuntime;

test('routes : administrateur seulement, lecture comprise ; lot refusé avec un code', async (t) => {
  const { app, call, repos } = await boot(t);
  assert.equal(app.modules.registry.get('module-catalog').status, 'loaded', app.modules.registry.get('module-catalog').error);
  for (const role of ['operator', 'viewer']) for (const [m, u, p] of [['GET', '/catalog'], ['GET', '/status'], ['GET', '/history'], ['POST', '/plan', { install: ['nouveau'] }], ['POST', '/apply', { install: ['nouveau'] }], ['POST', '/refresh']]) assert.equal((await call(role, m, u, p)).status, 403, `${role} ${m} ${u}`);
  const c = await call('admin', 'GET', '/catalog'); assert.equal(c.status, 200); assert.ok(c.body.modules.some((m) => m.id === 'nouveau'));
  assert.equal((await call('admin', 'POST', '/apply', { install: ['../x'] })).status, 400);
  const r = await call('admin', 'POST', '/apply', { install: ['nouveau'] });
  assert.deepEqual([r.status, r.body.error], [409, 'SUPERVISOR_REQUIRED']); // hors superviseur : aucune bascule possible
  assert.ok(repos.audit._all.some((a) => a.action === 'modules.apply' && a.outcome === 'failure'));
});

test('MCP : adminOnly invisible et refusé sans rôle admin (opérateur, clé API, service interne)', async (t) => {
  const { app } = await boot(t);
  const names = (p) => rt(app).describeTools(p).map((x) => x.name).filter((n) => n.startsWith('module_catalog_'));
  const base = { type: 'internal', name: 't', modules: ['*'], readOnly: false };
  for (const p of [{ ...base, role: 'operator' }, { ...base, role: 'viewer' }, base, { ...base, type: 'apiKey' }]) {
    assert.deepEqual(names(p), []);
    const r = await rt(app).callTool(p, 'module_catalog_list', {}); assert.ok(!r.found || r.isError);
    assert.equal((await rt(app).precheck(p, 'module_catalog_apply', { install: ['nouveau'] })).ok, false);
  }
  const admin = { ...base, role: 'admin' };
  assert.deepEqual(names(admin).sort(), ['module_catalog_apply', 'module_catalog_list']);
  assert.deepEqual(names({ ...admin, readOnly: true }), ['module_catalog_list']);
  const r = await rt(app).callTool(admin, 'module_catalog_list', { query: 'meteo' });
  assert.deepEqual(r.value.modules.map((m) => m.id), ['nouveau']);
});

test('permission modules:manage refusée hors de modules/', async (t) => {
  const { app } = await boot(t, 'modules-homelab');
  assert.equal(app.modules.registry.get('module-catalog').status, 'error');
  assert.equal(app.modules.registry.get('module-catalog').ctx.moduleCatalog, undefined);
});

test('événements du moteur réémis au nom du module', async (t) => {
  const { app } = await boot(t); const seen = [];
  app.modules.bus.on('module-catalog.batch_failed', (e) => seen.push(e));
  app.modules.bus.emit({ type: 'system.modules.failed', severity: 'error', payload: { code: 'BUILD_FAILED' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen[0].payload.code, 'BUILD_FAILED'); assert.equal(seen[0].severity, 'warning');
});

test('batch_recovered : seulement si le lot précédent avait échoué', async () => {
  const { register } = await import('../backend/index.js');
  const handlers = {}; const out = []; let rows = [];
  const noop = () => {};
  await register({
    moduleCatalog: { history: async () => rows }, router: { get: noop, post: noop, requireRole: () => noop }, logger: console,
    events: { on: (n, f) => { handlers[n] = f; }, emit: (n) => out.push(n) },
  });
  rows = [{ id: 'b', status: 'completed' }, { id: 'a', status: 'completed' }];
  await handlers['system.modules.completed']({ payload: { historyId: 'b' } });
  assert.deepEqual(out, ['module-catalog.batch_completed']);
  rows = [{ id: 'c', status: 'completed' }, { id: 'x', status: 'rolled_back' }, { id: 'b', status: 'failed' }, { id: 'a', status: 'completed' }];
  await handlers['system.modules.completed']({ payload: { historyId: 'c' } });
  assert.deepEqual(out.slice(1), ['module-catalog.batch_completed', 'module-catalog.batch_recovered']);
});
