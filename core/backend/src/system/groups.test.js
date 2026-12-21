import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { effectiveAllowedModules } from '../auth/groups.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000' });

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  for (const [email, role] of [['admin@x.io', 'admin'], ['op@x.io', 'operator']]) await repos.users.create({ email, passwordHash: pw, role });
  const app = await buildServer({ withDb: false, repos, config });
  const login = async (email, password = 'correct-horse') => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } }));
  const tokens = { admin: (await login('admin@x.io')).json().accessToken, op: (await login('op@x.io')).json().accessToken };
  const call = (who, method, url, payload, token) => app.inject({ method, url, payload, headers: who || token ? { authorization: `Bearer ${token ?? tokens[who]}` } : {} });
  return { app, repos, call, login, tokens };
}

test('effectiveAllowedModules : union, jokers et admin', () => {
  assert.deepEqual(effectiveAllowedModules({ role: 'viewer', allowedModules: ['a'] }, [{ allowedModules: ['b'] }]).sort(), ['a', 'b']);
  assert.equal(effectiveAllowedModules({ role: 'viewer', allowedModules: ['a'] }, [{ allowedModules: '*' }]), '*');
  assert.equal(effectiveAllowedModules({ role: 'viewer', allowedModules: '*' }, []), '*');
  assert.equal(effectiveAllowedModules({ role: 'admin', allowedModules: [] }, []), '*');
  assert.deepEqual(effectiveAllowedModules({ role: 'viewer', allowedModules: ['a'] }, []), ['a']);
});

test('RBAC : routes /api/system/groups* réservées à l\'admin', async () => {
  const { app, call } = await setup();
  for (const [m, u, p] of [['GET', '/api/system/groups'], ['POST', '/api/system/groups', { name: 'x' }], ['PATCH', '/api/system/groups/zz', { name: 'y' }], ['DELETE', '/api/system/groups/zz'], ['PUT', '/api/system/groups/zz/members', { add: [] }]]) {
    assert.equal((await call(null, m, u, p)).statusCode, 401, `${m} ${u}`);
    assert.equal((await call('op', m, u, p)).statusCode, 403, `${m} ${u}`);
  }
  await app.close();
});

test('CRUD groupe, appartenance multiple et nom unique', async () => {
  const { app, repos, call } = await setup();
  const g1 = (await call('admin', 'POST', '/api/system/groups', { name: 'Famille' })).json();
  assert.equal((await call('admin', 'POST', '/api/system/groups', { name: 'famille' })).statusCode, 409);
  const g2 = (await call('admin', 'POST', '/api/system/groups', { name: 'Invités', description: 'x' })).json();
  const bad = await call('admin', 'POST', '/api/system/users', { email: 'u@x.io', password: 'longenough', role: 'viewer', groupIds: ['nope'] });
  assert.equal(bad.statusCode, 400);
  const ok = await call('admin', 'POST', '/api/system/users', { email: 'u@x.io', password: 'longenough', role: 'viewer', groupIds: [g1.id, g2.id] });
  assert.equal(ok.statusCode, 201);
  assert.deepEqual(ok.json().groupIds, [g1.id, g2.id]);
  const uid = ok.json().id;
  const list = (await call('admin', 'GET', '/api/system/groups')).json();
  assert.deepEqual(list.find((g) => g.id === g1.id).memberIds, [uid]);
  await call('admin', 'PUT', `/api/system/groups/${g1.id}/members`, { remove: [uid] });
  assert.deepEqual((await repos.users.findById(uid)).groupIds, [g2.id]);
  assert.equal((await call('admin', 'DELETE', `/api/system/groups/${g2.id}`)).statusCode, 200);
  assert.deepEqual((await repos.users.findById(uid)).groupIds, []);
  assert.equal((await call('admin', 'DELETE', `/api/system/groups/${g2.id}`)).statusCode, 404);
  await app.close();
});

test('modules autorisés fusionnés via les groupes', async () => {
  const { app, repos, call, login } = await setup();
  const g = await repos.groups.create({ name: 'G', allowedModules: ['mod-a'] });
  const made = await call('admin', 'POST', '/api/system/users', { email: 'v@x.io', password: 'longenough', role: 'viewer', allowedModules: [] });
  const v = (await login('v@x.io', 'longenough')).json().accessToken;
  assert.equal((await call(null, 'GET', '/api/modules/mod-a/x', null, v)).statusCode, 403);
  assert.deepEqual((await call(null, 'GET', '/api/auth/me', null, v)).json().allowedModules, []);
  await call('admin', 'PUT', `/api/system/groups/${g.id}/members`, { add: [made.json().id] });
  assert.equal((await call(null, 'GET', '/api/auth/me', null, v)).statusCode, 401, 'sessions révoquées au changement de droits');
  const v2 = (await login('v@x.io', 'longenough')).json().accessToken;
  assert.deepEqual((await call(null, 'GET', '/api/auth/me', null, v2)).json().allowedModules, ['mod-a']);
  assert.notEqual((await call(null, 'GET', '/api/modules/mod-a/x', null, v2)).statusCode, 403);
  await app.close();
});

test('compte de service : connexion et jeton refusés, mot de passe vérifiable par les modules', async () => {
  const { app, repos, call, login } = await setup();
  const ok = await call('admin', 'POST', '/api/system/users', { email: 's@x.io', password: 'longenough', role: 'operator', serviceOnly: true });
  assert.equal(ok.statusCode, 400, 'rôle non viewer refusé');
  const made = await call('admin', 'POST', '/api/system/users', { email: 's@x.io', password: 'longenough', serviceOnly: true, role: 'viewer' });
  assert.equal(made.statusCode, 201);
  assert.equal(made.json().serviceOnly, true);
  const res = await login('s@x.io', 'longenough');
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error, 'invalid_credentials');
  // un compte existant devenant « service » perd sa session
  const { id } = (await call('admin', 'POST', '/api/system/users', { email: 'c@x.io', password: 'longenough', role: 'operator' })).json();
  const tok = (await login('c@x.io', 'longenough')).json().accessToken;
  assert.equal((await call(null, 'GET', '/api/auth/me', null, tok)).statusCode, 200);
  const p = await call('admin', 'PATCH', `/api/system/users/${id}`, { serviceOnly: true });
  assert.equal(p.statusCode, 200);
  assert.equal(p.json().role, 'viewer');
  assert.equal((await call(null, 'GET', '/api/auth/me', null, tok)).statusCode, 401);
  assert.equal((await login('c@x.io', 'longenough')).statusCode, 401);
  assert.ok(JSON.stringify(repos.audit._all).includes('service_only'));
  // l'administrateur ne peut pas se convertir lui-même
  const adminId = String((await repos.users.findByEmail('admin@x.io'))._id);
  assert.equal((await call('admin', 'PATCH', `/api/system/users/${adminId}`, { serviceOnly: true })).statusCode, 409);
  await app.close();
});
