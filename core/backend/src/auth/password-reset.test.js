import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { hashPassword, verifyPassword } from './password.js';
import { resetFromServer } from './password-reset.js';
import { checkPassword } from './policy.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });
const crypto = createCrypto({ masterKey: 'a'.repeat(64) });
const PWD = 'correct-horse';
const NEW = 'nouveau-mot-de-passe';
const EMAIL = 'u@example.com';
const BASE = 'https://os.example.com';

/** Serveur avec un SMTP factice (`sent`) déclaré comme intégration courriel par défaut. */
async function setup({ publicUrl = BASE, mail = true } = {}) {
  const sent = [];
  const repos = memoryRepos();
  const admin = await repos.users.create({ email: 'admin@example.com', passwordHash: await hashPassword(PWD), role: 'admin' });
  const user = await repos.users.create({ email: EMAIL, passwordHash: await hashPassword(PWD), role: 'viewer' });
  const app = await buildServer({ withDb: false, repos, config, crypto, integrationFactories: { smtp: () => ({ sendMail: async (m) => { sent.push(m); }, close: () => {} }) } });
  const adminToken = (await login(app, 'admin@example.com')).json().accessToken;
  if (mail) {
    const r = await app.inject({ method: 'POST', url: '/api/system/integrations', headers: auth(adminToken), payload: { name: 'SMTP', driver: 'smtp', config: { host: '192.168.1.25', port: 587, fromAddress: 'os@example.com' }, isDefault: true } });
    assert.equal(r.statusCode, 201, r.body);
  }
  if (publicUrl) await app.systemSettings.patch({ general: { publicUrl } });
  return { app, repos, user, admin, adminToken, sent };
}
const auth = (token) => ({ authorization: `Bearer ${token}` });
const login = (app, email = EMAIL, password = PWD) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
const post = (app, path, payload, headers = {}) => app.inject({ method: 'POST', url: `/api/auth/password/${path}`, payload, headers });
const flush = () => new Promise((r) => setTimeout(r, 30));
const tokenOf = (s) => /#token=([A-Za-z0-9_-]+)/.exec(s)[1];
/** Demande un lien par courriel et retourne le jeton reçu. */
async function request(app, sent, email = EMAIL) {
  await post(app, 'forgot', { email });
  await flush();
  return tokenOf(sent.at(-1).text);
}

test('courriel : lien basé sur l\'URL publique (jamais sur Host), même réponse pour un compte inconnu', async () => {
  const { app, sent, repos } = await setup();
  const known = await post(app, 'forgot', { email: EMAIL }, { host: 'evil.example.net' });
  const unknown = await post(app, 'forgot', { email: 'personne@example.com' });
  await flush();
  assert.equal(known.statusCode, 200);
  assert.equal(known.body, unknown.body);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes(`${BASE}/reset-password#token=`));
  assert.ok(!sent[0].text.includes('evil.example.net'));
  assert.ok(!JSON.stringify(repos.passwordResets.rows).includes(tokenOf(sent[0].text)), 'jeton haché en base');
  // Délai anti-rafale par compte.
  await post(app, 'forgot', { email: EMAIL });
  await flush();
  assert.equal(sent.length, 1);
});

test('courriel indisponible sans URL publique ou sans intégration', async () => {
  for (const opts of [{ publicUrl: '' }, { mail: false }]) {
    const { app, sent, repos } = await setup(opts);
    assert.deepEqual((await app.inject({ url: '/api/auth/password/options' })).json(), { email: false });
    await post(app, 'forgot', { email: EMAIL });
    await flush();
    assert.equal(sent.length, 0);
    assert.equal(repos.passwordResets.rows.length, 0);
  }
  const { app } = await setup();
  assert.deepEqual((await app.inject({ url: '/api/auth/password/options' })).json(), { email: true });
});

test('comptes externes, suspendus et de service : aucun courriel', async () => {
  const { app, sent, repos, user } = await setup();
  for (const patch of [{ authSource: 'idp1' }, { authSource: 'local', isActive: false }, { isActive: true, serviceOnly: true }]) {
    await repos.users.update(user._id, patch);
    await post(app, 'forgot', { email: EMAIL });
    await flush();
  }
  assert.equal(sent.length, 0);
});

test('réinitialisation : politique vérifiée sans brûler le lien, usage unique, sessions fermées', async () => {
  const { app, sent } = await setup();
  const session = await login(app);
  const cookie = session.cookies.find((c) => c.name === 'ologicos_refresh').value;
  const token = await request(app, sent);
  assert.equal((await post(app, 'reset/check', { token })).statusCode, 200);
  const weak = await post(app, 'reset', { token, newPassword: 'abc' });
  assert.equal(weak.json().error, 'weak_password');
  const ok = await post(app, 'reset', { token, newPassword: NEW });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().accessToken, undefined, 'pas de connexion automatique');
  assert.equal((await post(app, 'reset', { token, newPassword: 'encore-un-autre' })).json().error, 'invalid_token');
  assert.equal((await app.inject({ url: '/api/auth/me', headers: auth(session.json().accessToken) })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { ologicos_refresh: cookie } })).statusCode, 401);
  assert.equal((await login(app)).statusCode, 401);
  assert.equal((await login(app, EMAIL, NEW)).statusCode, 200);
});

test('lien caduc : expiration, mot de passe déjà changé, courriel changé', async () => {
  for (const spoil of [
    async ({ repos }) => { repos.passwordResets.rows[0].expiresAt = new Date(Date.now() - 1); },
    async ({ repos, user }) => { await repos.users.bumpTokenVersion(user._id); },
    async ({ repos, user }) => { await repos.users.update(user._id, { email: 'autre@example.com' }); },
  ]) {
    const ctx = await setup();
    const token = await request(ctx.app, ctx.sent);
    await spoil(ctx);
    assert.equal((await post(ctx.app, 'reset/check', { token })).statusCode, 400);
    assert.equal((await post(ctx.app, 'reset', { token, newPassword: NEW })).json().error, 'invalid_token');
  }
});

test('2FA : toujours exigée après réinitialisation', async () => {
  const { app, sent, repos, user } = await setup();
  await repos.users.update(user._id, { twoFactor: { enabled: true, secretEncrypted: null, backupCodes: [], lastStep: -1 } });
  const token = await request(app, sent);
  assert.equal((await post(app, 'reset', { token, newPassword: NEW })).statusCode, 200);
  assert.equal(user.twoFactor.enabled, true);
  assert.equal((await login(app, EMAIL, NEW)).json().requires2FA, true);
});

test('lien admin : réservé aux admins, sans courriel, refusé pour un compte externe', async () => {
  const { app, repos, user, adminToken } = await setup({ mail: false, publicUrl: '' });
  const url = `/api/system/users/${user._id}/password-reset-link`;
  const viewer = (await login(app)).json().accessToken;
  assert.equal((await app.inject({ method: 'POST', url, headers: auth(viewer) })).statusCode, 403);
  const r = await app.inject({ method: 'POST', url, headers: auth(adminToken) });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(r.json().path.startsWith('/reset-password#token='));
  assert.equal((await post(app, 'reset', { token: tokenOf(r.json().path), newPassword: NEW })).statusCode, 200);
  await repos.users.update(user._id, { authSource: 'idp1' });
  assert.equal((await app.inject({ method: 'POST', url, headers: auth(adminToken) })).json().error, 'external_account');
});

test('URL publique : http(s) sans identifiants ni paramètres', async () => {
  const { app } = await setup();
  for (const bad of ['ftp://x.example.com', 'https://u:p@x.example.com', 'https://x.example.com/?a=1', 'pas une url']) {
    await assert.rejects(app.systemSettings.patch({ general: { publicUrl: bad } }), bad);
  }
});

test('commande serveur : mot de passe temporaire conforme, 2FA conservée sauf demande', async () => {
  const { repos, user } = await setup();
  const deps = { users: repos.users, refreshTokens: repos.refreshTokens, trustedDevices: { deleteAllForUser: async () => {} }, challenges: { deleteAllForUser: async () => {} }, passwordResets: repos.passwordResets };
  const policy = { minLength: 30, requireMixedCase: true, requireDigit: true, requireSymbol: true };
  await repos.users.update(user._id, { twoFactor: { enabled: true, backupCodes: [] } });
  const r = await resetFromServer(deps, EMAIL, { policy });
  assert.deepEqual(checkPassword(r.password, policy), []);
  assert.ok(await verifyPassword(user.passwordHash, r.password));
  assert.equal(r.twoFactorKept, true);
  await resetFromServer(deps, EMAIL, { disable2fa: true });
  assert.equal(user.twoFactor.enabled, false);
  await assert.rejects(resetFromServer(deps, 'personne@example.com'));
});
