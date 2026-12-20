import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from './password.js';
import { ntHash } from './nthash.js';
import { memoryRepos } from '../test-helpers.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000' });
const crypto = createCrypto({ masterKey: 'a'.repeat(64) });
const PWD = 'correct-horse';

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword(PWD);
  for (const email of ['a@x.io', 'b@x.io']) await repos.users.create({ email, passwordHash: pw, role: 'operator' });
  const app = await buildServer({ withDb: false, repos, config, crypto });
  const login = async (email) => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PWD } })).json().accessToken;
  let token = await login('a@x.io');
  const call = (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  return { app, repos, call, setToken: (t) => { token = t; } };
}

test('profil : identité, contacts, préférences et notifications enregistrés et relus', async () => {
  const { app, call } = await setup();
  const r = await call('PATCH', '/api/auth/profile', {
    firstName: 'Ada', lastName: 'Lovelace', mobile: '+1 514-555-0100', phone: '514 555 0101', jobTitle: 'Admin', organization: 'Ordi-Logic',
    timezone: 'America/Toronto', dateFormat: 'ymd', timeFormat: '24h', notifications: { email: true, minSeverity: 'critical' },
  });
  assert.equal(r.statusCode, 200);
  const u = (await call('GET', '/api/auth/me')).json();
  assert.equal(u.displayName, 'Ada Lovelace');
  assert.equal(u.mobile, '+1 514-555-0100');
  assert.equal(u.timezone, 'America/Toronto');
  assert.deepEqual(u.notifications, { inApp: true, email: true, minSeverity: 'critical', sound: false });
  assert.ok(!/passwordHash|ntHash/.test(JSON.stringify(u)));
  await app.close();
});

test('profil : validations (téléphone, fuseau, avatar, rôle ignoré)', async () => {
  const { app, call } = await setup();
  assert.equal((await call('PATCH', '/api/auth/profile', { mobile: 'abc<script>' })).statusCode, 400);
  assert.equal((await call('PATCH', '/api/auth/profile', { timezone: 'Mars/Olympus' })).statusCode, 400);
  assert.equal((await call('PATCH', '/api/auth/profile', { avatar: 'https://evil/x.png' })).statusCode, 400);
  assert.equal((await call('PATCH', '/api/auth/profile', { avatar: 'data:image/png;base64,iVBORw0KGgo=' })).statusCode, 200);
  assert.equal((await call('PATCH', '/api/auth/profile', { avatar: '' })).statusCode, 200);
  assert.equal((await call('PATCH', '/api/auth/profile', { role: 'admin' })).statusCode, 400);
  await app.close();
});

test('profil : changer de courriel exige le mot de passe actuel, refuse un doublon et révoque les sessions', async () => {
  const { app, repos, call } = await setup();
  assert.equal((await call('PATCH', '/api/auth/profile', { email: 'new@x.io' })).statusCode, 400);
  assert.equal((await call('PATCH', '/api/auth/profile', { email: 'new@x.io', currentPassword: 'wrong' })).statusCode, 403);
  assert.equal((await call('PATCH', '/api/auth/profile', { email: 'B@x.io', currentPassword: PWD })).statusCode, 409);
  const ok = await call('PATCH', '/api/auth/profile', { email: 'New@X.io', currentPassword: PWD });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().user.email, 'new@x.io');
  assert.ok(ok.json().accessToken);
  assert.ok(await repos.users.findByEmail('new@x.io'));
  assert.equal((await call('GET', '/api/auth/me')).statusCode, 401, 'ancien jeton révoqué');
  await app.close();
});

test('mot de passe SMB : hash NT chiffré sur la fiche, jamais renvoyé, retirable', async () => {
  const { app, repos, call } = await setup();
  assert.equal((await call('PUT', '/api/auth/smb-password', { currentPassword: 'wrong', password: 'smb-secret-1' })).statusCode, 403);
  assert.equal((await call('PUT', '/api/auth/smb-password', { currentPassword: PWD, password: 'short' })).statusCode, 400);
  const r = await call('PUT', '/api/auth/smb-password', { currentPassword: PWD, password: 'smb-secret-1' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().user.smbPasswordSet, true);
  assert.ok(!r.body.includes('smb-secret-1') && !/ntHash/.test(r.body));
  const stored = await repos.users.findByEmail('a@x.io');
  assert.equal(crypto.decrypt(stored.ntHash, `user:${stored._id}:smb`), ntHash('smb-secret-1').toString('hex'));
  assert.ok(!JSON.stringify(repos.audit._all).includes('smb-secret-1'));
  const del = await call('DELETE', '/api/auth/smb-password');
  assert.equal(del.json().user.smbPasswordSet, false);
  assert.equal((await repos.users.findByEmail('a@x.io')).ntHash, undefined);
  await app.close();
});
