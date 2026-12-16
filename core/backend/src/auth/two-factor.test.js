import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { hashPassword } from './password.js';
import { base32Decode, hotp } from './totp.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });
const crypto = createCrypto({ masterKey: 'a'.repeat(64) });
const PWD = 'correct-horse';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';

async function setup() {
  const repos = memoryRepos();
  const user = await repos.users.create({ email: 'u@example.com', passwordHash: await hashPassword(PWD), role: 'admin' });
  const app = await buildServer({ withDb: false, repos, config, crypto });
  return { app, repos, user };
}
const login = (app, headers = {}, cookies = {}) => app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'user-agent': UA, ...headers }, cookies, payload: { email: 'u@example.com', password: PWD } });
const auth = (token) => ({ authorization: `Bearer ${token}` });
const codeNow = (secret, d = 0) => hotp(base32Decode(secret), Math.floor(Date.now() / 30000) + d);

/** Active le 2FA et retourne { secret, backupCodes, token }. */
async function enable(app) {
  const l = (await login(app)).json();
  const setup = await app.inject({ method: 'POST', url: '/api/auth/2fa/setup', headers: auth(l.accessToken) });
  assert.equal(setup.statusCode, 200);
  const { manualSecret, qrCodeDataUrl, otpauthUri } = setup.json();
  assert.match(qrCodeDataUrl, /^data:image\/png;base64,/);
  assert.ok(otpauthUri.includes(manualSecret));
  const v = await app.inject({ method: 'POST', url: '/api/auth/2fa/verify-setup', headers: auth(l.accessToken), payload: { code: codeNow(manualSecret) } });
  assert.equal(v.statusCode, 200);
  return { secret: manualSecret, backupCodes: v.json().backupCodes, token: v.json().accessToken };
}

test('enrôlement : secret chiffré en base, 8 codes de secours hachés, jamais en clair', async () => {
  const { app, user } = await setup();
  const { secret, backupCodes } = await enable(app);
  assert.equal(backupCodes.length, 8);
  assert.equal(user.twoFactor.enabled, true);
  assert.ok(user.twoFactor.secretEncrypted.ct, 'secret chiffré AES-GCM');
  const dump = JSON.stringify(user);
  assert.ok(!dump.includes(secret));
  for (const c of backupCodes) assert.ok(!dump.includes(c));
  assert.equal(user.twoFactor.backupCodes.length, 8);
});

test('mauvais code à la validation : 401 et 2FA reste inactif', async () => {
  const { app, user } = await setup();
  const l = (await login(app)).json();
  await app.inject({ method: 'POST', url: '/api/auth/2fa/setup', headers: auth(l.accessToken) });
  const v = await app.inject({ method: 'POST', url: '/api/auth/2fa/verify-setup', headers: auth(l.accessToken), payload: { code: '000000' } });
  assert.equal(v.statusCode, 401);
  assert.notEqual(user.twoFactor?.enabled, true);
});

test('login : challenge, jamais de session sans code, challenge inutilisable comme JWT API', async () => {
  const { app } = await setup();
  const { secret } = await enable(app);
  const r = (await login(app)).json();
  assert.equal(r.requires2FA, true);
  assert.equal(r.accessToken, undefined);
  const api = await app.inject({ method: 'GET', url: '/api/auth/me', headers: auth(r.challengeToken) });
  assert.equal(api.statusCode, 401);
  const bad = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: '123456' } });
  assert.equal(bad.statusCode, 401);
  // Le pas courant a été consommé à l'activation : on utilise le pas suivant (dans la tolérance ±1).
  const ok = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: codeNow(secret, 1) } });
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.json().accessToken);
  assert.equal(ok.json().user.twoFactorEnabled, true);
  // Défi à usage unique.
  const again = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: codeNow(secret, -1) } });
  assert.equal(again.statusCode, 401);
});

test('anti-brute-force : 5 tentatives max par challenge', async () => {
  const { app } = await setup();
  const { secret } = await enable(app);
  const r = (await login(app)).json();
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: '00000' + i } })).statusCode);
  assert.deepEqual(codes, [401, 401, 401, 401, 401]);
  const sixth = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: codeNow(secret, 1) } });
  assert.equal(sixth.statusCode, 429);
  const seventh = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: codeNow(secret, 1) } });
  assert.equal(seventh.statusCode, 401);
});

test('code de secours : usage unique', async () => {
  const { app } = await setup();
  const { backupCodes } = await enable(app);
  const use = async () => {
    const r = (await login(app)).json();
    return app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: backupCodes[0].toLowerCase() } });
  };
  assert.equal((await use()).statusCode, 200);
  assert.equal((await use()).statusCode, 401);
});

test('poste de confiance : cookie HttpOnly, saut du 2FA, liste, révocation', async () => {
  const { app } = await setup();
  const { secret } = await enable(app);
  const r = (await login(app)).json();
  const ok = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', headers: { 'user-agent': UA }, payload: { challengeToken: r.challengeToken, code: codeNow(secret, 1), trustDevice: true } });
  assert.equal(ok.statusCode, 200);
  const cookie = ok.cookies.find((c) => c.name === 'ologicos_trusted_device');
  assert.ok(cookie.httpOnly); assert.equal(cookie.sameSite, 'Strict');
  assert.ok(cookie.expires - Date.now() > 29 * 86_400_000);

  const direct = await login(app, {}, { ologicos_trusted_device: cookie.value });
  assert.ok(direct.json().accessToken, 'session directe sans code');

  const list = await app.inject({ method: 'GET', url: '/api/auth/2fa/trusted-devices', headers: auth(direct.json().accessToken), cookies: { ologicos_trusted_device: cookie.value } });
  const rows = list.json();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].deviceLabel, 'Chrome sur Windows 10/11');
  assert.equal(rows[0].current, true);
  assert.equal(rows[0].tokenHash, undefined);

  const del = await app.inject({ method: 'DELETE', url: `/api/auth/2fa/trusted-devices/${rows[0].id}`, headers: auth(direct.json().accessToken) });
  assert.equal(del.statusCode, 200);
  assert.equal((await login(app, {}, { ologicos_trusted_device: cookie.value })).json().requires2FA, true);
});

test('poste de confiance désactivé par les réglages : pas de cookie', async () => {
  const { app } = await setup();
  const { secret } = await enable(app);
  app.systemSettings = { get: () => ({ security: { trustedDeviceDays: 0 } }) };
  const r = (await login(app)).json();
  assert.equal(r.trustedDeviceDays, 0);
  const ok = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: codeNow(secret, 1), trustDevice: true } });
  assert.equal(ok.cookies.find((c) => c.name === 'ologicos_trusted_device'), undefined);
});

test('désactivation : mot de passe + code exigés, postes révoqués', async () => {
  const { app, user } = await setup();
  const { secret, backupCodes } = await enable(app);
  const r = (await login(app)).json();
  const ok = await app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: r.challengeToken, code: codeNow(secret, 1), trustDevice: true } });
  const t = ok.json().accessToken;
  const noPwd = await app.inject({ method: 'POST', url: '/api/auth/2fa/disable', headers: auth(t), payload: { password: 'faux', code: backupCodes[0] } });
  assert.equal(noPwd.statusCode, 403);
  const noCode = await app.inject({ method: 'POST', url: '/api/auth/2fa/disable', headers: auth(t), payload: { password: PWD, code: '000000' } });
  assert.equal(noCode.statusCode, 401);
  const done = await app.inject({ method: 'POST', url: '/api/auth/2fa/disable', headers: auth(t), payload: { password: PWD, code: backupCodes[0] } });
  assert.equal(done.statusCode, 200);
  assert.equal(user.twoFactor.enabled, false);
  assert.equal(user.twoFactor.secretEncrypted, null);
  const l = await login(app, {}, { ologicos_trusted_device: ok.cookies.find((c) => c.name === 'ologicos_trusted_device').value });
  assert.ok(l.json().accessToken && !l.json().requires2FA);
});

test('reset-2fa admin : réservé aux admins, audité, révoque tout', async () => {
  const { app, repos, user } = await setup();
  await enable(app);
  const viewer = await repos.users.create({ email: 'v@example.com', passwordHash: await hashPassword(PWD), role: 'viewer' });
  const vTok = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'v@example.com', password: PWD } })).json().accessToken;
  assert.equal((await app.inject({ method: 'POST', url: `/api/system/users/${user._id}/reset-2fa`, headers: auth(vTok) })).statusCode, 403);
  void viewer;
  // L'admin a le 2FA : on se connecte via un second admin sans 2FA.
  await repos.users.create({ email: 'a2@example.com', passwordHash: await hashPassword(PWD), role: 'admin' });
  const aTok = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a2@example.com', password: PWD } })).json().accessToken;
  const res = await app.inject({ method: 'POST', url: `/api/system/users/${user._id}/reset-2fa`, headers: auth(aTok) });
  assert.equal(res.statusCode, 200);
  assert.equal(user.twoFactor.enabled, false);
  await new Promise((r) => setImmediate(r));
  assert.ok(repos.audit._all.some((a) => a.action === 'users.2fa_reset'));
  assert.ok(!JSON.stringify(repos.audit._all).includes('secretEncrypted'));
});

test('2FA imposé aux admins : accès limité tant qu’il n’est pas activé', async () => {
  const { app } = await setup();
  app.systemSettings = { get: () => ({ security: { require2faForAdmins: true, trustedDeviceDays: 30 } }) };
  const l = (await login(app)).json();
  assert.equal(l.user.mustSetup2fa, true);
  assert.equal((await app.inject({ method: 'GET', url: '/api/system/users', headers: auth(l.accessToken) })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/2fa/setup', headers: auth(l.accessToken) })).statusCode, 200);
});

test('rotation de clé : le secret TOTP est rechiffré avec la clé courante et reste valide', async () => {
  const { rotateTwoFactorSecrets } = await import('./rotate.js');
  const { app, repos, user } = await setup();
  const { secret } = await enable(app);
  const next = createCrypto({ masterKey: 'b'.repeat(64), masterKeyId: 'k2', oldKeys: `k1:${'a'.repeat(64)}` });
  const dry = await rotateTwoFactorSecrets({ users: repos.users, crypto: next, dryRun: true });
  assert.equal(dry.rotated, 1); assert.equal(user.twoFactor.secretEncrypted.v, 'k1');
  const r = await rotateTwoFactorSecrets({ users: repos.users, crypto: next });
  assert.deepEqual([r.rotated, r.failed.length], [1, 0]);
  assert.equal(user.twoFactor.secretEncrypted.v, 'k2');
  assert.equal(next.decrypt(user.twoFactor.secretEncrypted, `user:${user._id}:totp`), secret);
  assert.equal((await rotateTwoFactorSecrets({ users: repos.users, crypto: next })).rotated, 0);
});

// Le plafond par défi ne suffit pas : les défis sont renouvelables avec le mot de passe. Les échecs sont comptés par compte.
let ipSeq = 0;
async function guess(app, code) {
  const remoteAddress = `198.51.100.${++ipSeq}`; // IP différente à chaque essai : le plafond par IP ne joue pas
  const l = await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress, payload: { email: 'u@example.com', password: PWD } });
  return app.inject({ method: 'POST', url: '/api/auth/login/2fa', remoteAddress, payload: { challengeToken: l.json().challengeToken, code: code() } });
}

test('anti-brute-force par compte : 10 échecs en 15 min verrouillent, même avec des défis neufs', async (t) => {
  const { app } = await setup();
  const { secret } = await enable(app);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (let i = 0; i < 10; i++) assert.equal((await guess(app, () => 'xxxxxx')).statusCode, 401);
  const locked = await guess(app, () => codeNow(secret, 1));
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.json().error, 'too_many_attempts');
  t.mock.timers.tick(16 * 60_000);
  assert.equal((await guess(app, () => codeNow(secret))).statusCode, 200);
});

test('anti-brute-force par compte : une connexion réussie remet le compteur à zéro', async () => {
  const { app } = await setup();
  const { secret } = await enable(app);
  for (let i = 0; i < 9; i++) assert.equal((await guess(app, () => 'xxxxxx')).statusCode, 401);
  assert.equal((await guess(app, () => codeNow(secret, 1))).statusCode, 200);
  for (let i = 0; i < 9; i++) assert.equal((await guess(app, () => 'xxxxxx')).statusCode, 401);
});

test('anti-brute-force par compte : 50 échecs en 24 h verrouillent au-delà des fenêtres de 15 min', async (t) => {
  const { app } = await setup();
  const { secret } = await enable(app);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (let w = 0; w < 5; w++) {
    for (let i = 0; i < 10; i++) assert.equal((await guess(app, () => 'xxxxxx')).statusCode, 401);
    t.mock.timers.tick(16 * 60_000);
  }
  assert.equal((await guess(app, () => codeNow(secret))).statusCode, 429);
  t.mock.timers.tick(24 * 3600_000);
  assert.equal((await guess(app, () => codeNow(secret))).statusCode, 200);
});
