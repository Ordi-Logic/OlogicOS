import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000' });

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  for (const [email, role] of [['admin@x.io', 'admin'], ['op@x.io', 'operator'], ['view@x.io', 'viewer']]) await repos.users.create({ email, passwordHash: pw, role });
  const app = await buildServer({ withDb: false, repos, config });
  const tokens = {};
  for (const [k, email] of [['admin', 'admin@x.io'], ['op', 'op@x.io'], ['view', 'view@x.io']]) {
    tokens[k] = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  }
  const call = (who, method, url, payload) => app.inject({ method, url, payload, headers: who ? { authorization: `Bearer ${tokens[who]}` } : {} });
  return { app, repos, call };
}

test('RBAC : chaque route /api/system/users* refuse anonyme (401), operator et viewer (403)', async () => {
  const { app, repos, call } = await setup();
  const any = String((await repos.users.findByEmail('view@x.io'))._id);
  const routes = [['GET', '/api/system/users'], ['POST', '/api/system/users', { email: 'n@x.io', password: 'longenough', role: 'viewer' }],
    ['PATCH', `/api/system/users/${any}`, { role: 'admin' }], ['DELETE', `/api/system/users/${any}`]];
  for (const [m, u, p] of routes) {
    assert.equal((await call(null, m, u, p)).statusCode, 401, `${m} ${u} anonyme`);
    for (const who of ['op', 'view']) assert.equal((await call(who, m, u, p)).statusCode, 403, `${m} ${u} ${who}`);
  }
  assert.equal((await repos.users.findByEmail('view@x.io')).role, 'viewer', 'aucune élévation de privilège');
  await app.close();
});

test('liste : jamais de passwordHash ni tokenVersion', async () => {
  const { app, call } = await setup();
  const res = await call('admin', 'GET', '/api/system/users');
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().length, 3);
  assert.ok(!/passwordHash|tokenVersion|argon2/.test(res.body));
  await app.close();
});

test('création : mot de passe haché, doublon refusé, politique appliquée, audit sans secret', async () => {
  const { app, repos, call } = await setup();
  const ok = await call('admin', 'POST', '/api/system/users', { email: 'New@X.io', password: 'longenough', role: 'operator', displayName: 'Nouveau', allowedModules: ['ping-monitor'] });
  assert.equal(ok.statusCode, 400, 'module inconnu du registre vide');
  const ok2 = await call('admin', 'POST', '/api/system/users', { email: 'New@X.io', password: 'longenough', role: 'operator', displayName: 'Nouveau' });
  assert.equal(ok2.statusCode, 201);
  const stored = await repos.users.findByEmail('new@x.io');
  assert.match(stored.passwordHash, /^\$argon2id\$/);
  assert.equal((await call('admin', 'POST', '/api/system/users', { email: 'new@x.io', password: 'longenough', role: 'viewer' })).statusCode, 409);
  assert.equal((await call('admin', 'POST', '/api/system/users', { email: 'w@x.io', password: 'short', role: 'viewer' })).json().error, 'weak_password');
  const audits = JSON.stringify(repos.audit._all);
  assert.ok(audits.includes('users.create') && !audits.includes('longenough') && !audits.includes('argon2'));
  // le nouveau compte peut se connecter
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'new@x.io', password: 'longenough' } })).statusCode, 200);
  await app.close();
});

test('anti-verrouillage : ni soi-même, ni le dernier admin actif', async () => {
  const { app, repos, call } = await setup();
  const admin = String((await repos.users.findByEmail('admin@x.io'))._id);
  assert.equal((await call('admin', 'DELETE', `/api/system/users/${admin}`)).statusCode, 409);
  assert.equal((await call('admin', 'PATCH', `/api/system/users/${admin}`, { role: 'viewer' })).statusCode, 409);
  assert.equal((await call('admin', 'PATCH', `/api/system/users/${admin}`, { isActive: false })).statusCode, 409);
  // second admin : le premier peut alors le rétrograder mais pas supprimer le dernier
  const second = (await call('admin', 'POST', '/api/system/users', { email: 'a2@x.io', password: 'longenough', role: 'admin' })).json().id;
  assert.equal((await call('admin', 'PATCH', `/api/system/users/${second}`, { isActive: false })).statusCode, 200);
  const third = (await call('admin', 'POST', '/api/system/users', { email: 'a3@x.io', password: 'longenough', role: 'admin', isActive: false })).json().id;
  assert.equal((await call('admin', 'DELETE', `/api/system/users/${third}`)).statusCode, 200, 'un admin inactif est supprimable');
  assert.equal((await repos.users.countActiveAdmins()), 1);
  await app.close();
});

test('révocation : reset de mot de passe / désactivation invalident les JWT existants', async () => {
  const { app, repos, call } = await setup();
  const opId = String((await repos.users.findByEmail('op@x.io'))._id);
  assert.equal((await call('op', 'GET', '/api/auth/me')).statusCode, 200);
  const r = await call('admin', 'PATCH', `/api/system/users/${opId}`, { password: 'brand-new-pass' });
  assert.equal(r.statusCode, 200);
  assert.equal((await call('op', 'GET', '/api/auth/me')).statusCode, 401, 'ancien JWT révoqué');
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'op@x.io', password: 'brand-new-pass' } })).statusCode, 200);
  await call('admin', 'PATCH', `/api/system/users/${opId}`, { isActive: false });
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'op@x.io', password: 'brand-new-pass' } })).statusCode, 401, 'compte suspendu');
  await app.close();
});

test('profil : changement de mot de passe sans l\'ancien, rôle jamais modifiable', async () => {
  const { app, repos, call } = await setup();
  assert.equal((await call('view', 'PATCH', '/api/auth/profile', { newPassword: 'short' })).statusCode, 400, 'politique de mot de passe toujours appliquée');
  assert.equal((await call('view', 'PATCH', '/api/auth/profile', { role: 'admin' })).statusCode, 400);
  const ok = await call('view', 'PATCH', '/api/auth/profile', { newPassword: 'another-pass-1', locale: 'en' });
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.json().accessToken);
  assert.equal((await repos.users.findByEmail('view@x.io')).role, 'viewer');
  assert.equal((await call('view', 'PATCH', '/api/auth/profile', { locale: 'fr' })).statusCode, 401, 'ancien jeton révoqué (sessions réinitialisées)');
  await app.close();
});

test('RBAC modules : viewer en lecture seule, allowedModules filtre catalogue / instances / accès', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { createCrypto } = await import('../crypto/index.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'rbac-'));
  for (const id of ['alpha', 'beta']) {
    mkdirSync(path.join(dir, id, 'backend'), { recursive: true });
    writeFileSync(path.join(dir, id, 'module.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, category: 'test', name: id, connectors: [], instanceConfig: { autoGenerateFromSchema: true, schema: [{ key: 'host', type: 'string', label: 'h' }] } }));
    writeFileSync(path.join(dir, id, 'backend', 'index.js'), `export function register(ctx){ ctx.router.get('/ping', async()=>({ok:true})); ctx.router.post('/act', async()=>({done:true})); }`);
  }
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'op@x.io', passwordHash: pw, role: 'operator', allowedModules: ['alpha'] });
  await repos.users.create({ email: 'view@x.io', passwordHash: pw, role: 'viewer' });
  const cfg = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000', MODULES_DIR: dir, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config: cfg, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const tok = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const [a, o, v] = [await tok('admin@x.io'), await tok('op@x.io'), await tok('view@x.io')];
  const get = (h, url) => app.inject({ method: 'GET', url, headers: h });
  const post = (h, url) => app.inject({ method: 'POST', url, headers: h, payload: {} });
  const mkA = (await app.inject({ method: 'POST', url: '/api/instances', headers: a, payload: { moduleId: 'alpha', name: 'A1', config: {} } })).json();
  const mkB = (await app.inject({ method: 'POST', url: '/api/instances', headers: a, payload: { moduleId: 'beta', name: 'B1', config: {} } })).json();

  assert.equal((await post(v, '/api/modules/alpha/act')).statusCode, 403, 'viewer : écriture refusée');
  assert.equal((await get(v, '/api/modules/alpha/ping')).statusCode, 200, 'viewer : lecture OK');
  assert.equal((await post(o, '/api/modules/alpha/act')).statusCode, 200, 'operator : action autorisée sur son module');
  assert.equal((await post(o, '/api/modules/beta/act')).statusCode, 403, 'operator : module non autorisé');
  assert.equal((await get(o, '/api/modules/beta/ping')).statusCode, 403);
  assert.deepEqual((await get(o, '/api/modules')).json().map((m) => m.id), ['alpha']);
  assert.deepEqual((await get(o, '/api/instances')).json().map((i) => i.moduleId), ['alpha']);
  assert.equal((await get(o, `/api/instances/${mkB.id}`)).statusCode, 404);
  assert.equal((await get(o, `/api/instances/${mkA.id}`)).statusCode, 200);
  assert.equal((await get(a, '/api/modules')).json().length, 2, 'admin : tout');
  await app.close();
});

test('suppression : le partagé passe à l\'admin, le coffre privé est effacé, bureaux supprimés', async () => {
  const { app, repos, call } = await setup();
  const admin = String((await repos.users.findByEmail('admin@x.io'))._id);
  const op = String((await repos.users.findByEmail('op@x.io'))._id);
  repos.instances._all.push(
    { _id: 'i1', moduleId: 'm', name: 'privée', ownerId: op, visibility: 'private' },
    { _id: 'i2', moduleId: 'm', name: 'partagée', ownerId: op, visibility: 'shared' },
    { _id: 'i3', moduleId: 'm', name: 'autre', ownerId: admin, visibility: 'shared' },
  );
  await repos.vault.insert({ id: 'c1', label: 'a', ownerId: op, visibility: 'private' });
  await repos.vault.insert({ id: 'c2', label: 'b', ownerId: op, visibility: 'shared' });
  await repos.vault.insert({ id: 'c3', label: 'c', ownerId: op, visibility: 'private' }); // utilisée par une instance
  repos.instances._all[0].vaultBindings = { ssh: 'c3' };
  assert.deepEqual((await call('admin', 'GET', `/api/system/users/${op}/deletion-summary`)).json(), { privateCredentials: 1 });
  await repos.desktops.insert({ userId: op, name: 'perso', icon: 'grid', order: 0, widgets: [], rev: 0 });
  assert.equal((await call('admin', 'DELETE', `/api/system/users/${op}`)).statusCode, 200);
  assert.deepEqual(repos.instances._all.map((i) => [i.ownerId, i.visibility]), [[admin, 'private'], [admin, 'shared'], [admin, 'shared']]);
  assert.equal(await repos.vault.findById('c1'), null);
  assert.equal((await repos.vault.findById('c2')).ownerId, admin);
  assert.equal((await repos.vault.findById('c3')).ownerId, admin);
  assert.equal(await repos.desktops.count(op), 0);
  await app.close();
});

test('suppression : une réaffectation en échec laisse le compte, la suppression est rejouable', async () => {
  const { app, repos, call } = await setup();
  const id = String((await repos.users.findByEmail('op@x.io'))._id);
  const real = repos.instances?.reassignOwner;
  repos.instances.reassignOwner = async () => { throw new Error('base indisponible'); };
  assert.equal((await call('admin', 'DELETE', `/api/system/users/${id}`)).statusCode, 500);
  assert.ok(await repos.users.findById(id), 'compte conservé');
  repos.instances.reassignOwner = real ?? (async () => 0);
  assert.equal((await call('admin', 'DELETE', `/api/system/users/${id}`)).statusCode, 200);
  assert.equal(await repos.users.findById(id), null);
  await app.close();
});
