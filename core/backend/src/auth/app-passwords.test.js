// Mots de passe d'application : création / révocation (profil et admin), empreinte seule en base, vérification par la façade des modules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { createUsersFacade } from '../module-loader/users-facade.js';
import { hashPassword } from './password.js';
import { generateAppPassword, MAX_APP_PASSWORDS } from './app-passwords.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000' });
const crypto = createCrypto({ masterKey: 'a'.repeat(64) });
const PWD = 'correct-horse';

async function setup() {
  const repos = memoryRepos();
  const passwordHash = await hashPassword(PWD);
  const admin = await repos.users.create({ email: 'a@example.com', passwordHash, role: 'admin' });
  const user = await repos.users.create({ email: 'u@example.com', passwordHash, role: 'viewer' });
  const service = await repos.users.create({ email: 's@example.com', passwordHash, role: 'viewer', serviceOnly: true });
  const app = await buildServer({ withDb: false, repos, config, crypto });
  app.license = { hasFeature: () => true, getStatus: () => ({ features: ['ldap-server'] }) };
  const token = async (email) => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PWD } })).json().accessToken;
  const as = async (email) => { const t = await token(email); return (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${t}` } }); };
  return { app, repos, admin, user, service, as, facade: createUsersFacade({ users: repos.users, crypto }) };
}

test('format : 25 signes en 5 groupes, jamais deux fois le même', () => {
  const a = generateAppPassword(); const b = generateAppPassword();
  assert.match(a, /^([a-z2-9]{5}-){4}[a-z2-9]{5}$/);
  assert.notEqual(a, b);
});

test('profil : mot de passe actuel exigé, secret affiché une fois, seule l’empreinte en base, révocation immédiate', async () => {
  const { app, user, as, facade } = await setup();
  const me = await as('u@example.com');
  assert.equal((await me('POST', '/api/auth/app-passwords', { label: 'Proxmox', currentPassword: 'faux-mot' })).statusCode, 403);
  const r = await me('POST', '/api/auth/app-passwords', { label: 'Proxmox', currentPassword: PWD });
  assert.equal(r.statusCode, 201);
  const { id, password } = r.json();
  assert.ok(!JSON.stringify(user).includes(password));
  const listed = (await me('GET', '/api/auth/app-passwords')).json();
  assert.deepEqual([listed.available, listed.items.length, listed.items[0].label], [true, 1, 'Proxmox']);
  assert.ok(!JSON.stringify(listed).includes('hash'));
  assert.ok(!JSON.stringify((await me('GET', '/api/auth/me')).json()).includes('appPasswords'));
  assert.deepEqual(await facade.verifyAppPassword(user._id, password, 'ldap'), { ok: true });
  assert.ok(user.appPasswords[0].lastUsedAt);
  assert.equal((await facade.verifyAppPassword(user._id, PWD, 'ldap')).ok, false);
  assert.equal((await facade.verifyAppPassword(user._id, password, 'autre')).reason, 'INVALID');
  user.isActive = false;
  assert.equal((await facade.verifyAppPassword(user._id, password, 'ldap')).reason, 'INACTIVE');
  user.isActive = true;
  assert.equal((await me('DELETE', `/api/auth/app-passwords/${id}`)).statusCode, 200);
  assert.equal((await facade.verifyAppPassword(user._id, password, 'ldap')).reason, 'BAD_PASSWORD');
  await app.close();
});

test('administration : création réservée aux comptes de service, plafond, révocation, licence', async () => {
  const { app, user, service, as } = await setup();
  const admin = await as('a@example.com');
  const viewer = await as('u@example.com');
  assert.equal((await viewer('GET', `/api/system/users/${service._id}/app-passwords`)).statusCode, 403);
  assert.equal((await admin('POST', `/api/system/users/${user._id}/app-passwords`, { label: 'x' })).statusCode, 409);
  let last;
  for (let i = 0; i < MAX_APP_PASSWORDS; i++) { last = await admin('POST', `/api/system/users/${service._id}/app-passwords`, { label: `s${i}` }); assert.equal(last.statusCode, 201, last.body); }
  app.license = { hasFeature: () => false };
  assert.equal((await admin('GET', `/api/system/users/${service._id}/app-passwords`)).json().available, false);
  assert.equal((await admin('DELETE', `/api/system/users/${service._id}/app-passwords/${last.json().id}`)).statusCode, 200);
  assert.equal(service.appPasswords.length, MAX_APP_PASSWORDS - 1);
  await app.close();
});

test('réinitialisation du mot de passe par un administrateur : mots de passe d’application révoqués', async () => {
  const { app, user, as, facade } = await setup();
  const { password } = (await (await as('u@example.com'))('POST', '/api/auth/app-passwords', { label: 'x', currentPassword: PWD })).json();
  const r = await (await as('a@example.com'))('PATCH', `/api/system/users/${user._id}`, { password: 'Nouveau-Secret-42!' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await facade.verifyAppPassword(user._id, password, 'ldap')).ok, false);
  await app.close();
});
