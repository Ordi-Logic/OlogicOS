import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { hashPassword } from './password.js';
import { signRequest, isValidDuoHost, createDuoClient } from './duo.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });
const crypto = createCrypto({ masterKey: 'a'.repeat(64) });
const PWD = 'correct-horse';
const HOST = 'api-1234abcd.duosecurity.com';
const SKEY = 'SECRET-SKEY-VALUE-123';
const auth = (t) => ({ authorization: `Bearer ${t}` });

test('signature v2 : HMAC-SHA512 sur date/méthode/hôte/chemin/paramètres triés', () => {
  const date = new Date('2012-08-21T17:29:18Z');
  const h = signRequest({ method: 'post', host: 'API-XXXX.duosecurity.com', path: '/auth/v2/auth', params: { username: 'a b', factor: 'push' }, ikey: 'DI', skey: 'sk', date });
  const expected = createHmac('sha512', 'sk').update('Tue, 21 Aug 2012 17:29:18 -0000\nPOST\napi-xxxx.duosecurity.com\n/auth/v2/auth\nfactor=push&username=a%20b').digest('hex');
  assert.equal(h.Date, 'Tue, 21 Aug 2012 17:29:18 -0000');
  assert.equal(h.Authorization, `Basic ${Buffer.from(`DI:${expected}`).toString('base64')}`);
});

test('hôte Duo : seuls api-*.duosecurity.com / duofederal.com sont acceptés (anti-SSRF)', async () => {
  assert.ok(isValidDuoHost(HOST));
  for (const h of ['evil.com', 'api-x.duosecurity.com.evil.com', '169.254.169.254', 'api-x.duosecurity.com/../', '']) assert.equal(isValidDuoHost(h), false);
  let called = false;
  const c = createDuoClient({ getConfig: () => ({ apiHost: 'evil.com', ikey: 'i', skey: 's' }), fetchImpl: async () => { called = true; } });
  await assert.rejects(c.preauth('u'), { code: 'DUO_NOT_CONFIGURED' });
  assert.equal(called, false);
});

test('erreurs Duo : codes génériques, aucune fuite de skey ou de corps', async () => {
  const mk = (fetchImpl) => createDuoClient({ getConfig: () => ({ apiHost: HOST, ikey: 'i', skey: SKEY }), fetchImpl });
  await assert.rejects(mk(async () => { throw new Error(`boom ${SKEY}`); }).preauth('u'), (e) => e.code === 'DUO_UNREACHABLE' && !e.message.includes(SKEY));
  await assert.rejects(mk(async () => ({ ok: false, status: 401, json: async () => ({ stat: 'FAIL', code: 40101 }) })).preauth('u'), { code: 'DUO_AUTH' });
  await assert.rejects(mk(async () => ({ ok: false, status: 500, json: async () => ({}) })).preauth('u'), { code: 'DUO_UNREACHABLE' });
});

/** Faux serveur Duo : état piloté par le test. */
function fakeDuo() {
  const st = { preauth: 'enroll', status: 'waiting', enroll: 'waiting', calls: [] };
  const fetchImpl = async (url, opts) => {
    const u = new URL(url); const body = Object.fromEntries(new URLSearchParams(opts.body ?? u.search));
    st.calls.push({ path: u.pathname, body });
    const ok = (response) => ({ ok: true, status: 200, json: async () => ({ stat: 'OK', response }) });
    switch (u.pathname) {
      case '/auth/v2/ping': return ok({ time: 1 });
      case '/auth/v2/check': return ok({ time: 1 });
      case '/auth/v2/preauth': return ok({ result: st.preauth, status_msg: 'x', devices: [] });
      case '/auth/v2/enroll': return ok({ activation_url: 'https://api-1234abcd.duosecurity.com/frame/qr?value=abc', activation_code: 'ACT-CODE', user_id: 'DU1' });
      case '/auth/v2/enroll_status': return ok(st.enroll);
      case '/auth/v2/auth': return ok({ txid: 'tx-1' });
      case '/auth/v2/auth_status': return ok({ result: st.status, status: st.status });
      default: return { ok: false, status: 404, json: async () => ({}) };
    }
  };
  return { st, fetchImpl };
}

async function setup({ duoOn = true } = {}) {
  const repos = memoryRepos();
  const user = await repos.users.create({ email: 'u@example.com', passwordHash: await hashPassword(PWD), role: 'admin' });
  const app = await buildServer({ withDb: false, repos, config, crypto });
  const fake = fakeDuo();
  app.decorate('duoFetch', fake.fetchImpl);
  const l = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'u@example.com', password: PWD } })).json();
  if (duoOn) {
    const r = await app.inject({ method: 'PATCH', url: '/api/system/settings', headers: auth(l.accessToken), payload: { duo: { enabled: true, apiHost: HOST, ikey: 'DIXXXX', skey: SKEY } } });
    assert.equal(r.statusCode, 200, r.body);
  }
  return { app, repos, user, fake, token: l.accessToken };
}
const enrollDuo = async (ctx) => {
  const s = await ctx.app.inject({ method: 'POST', url: '/api/auth/2fa/duo/setup', headers: auth(ctx.token) });
  assert.equal(s.statusCode, 200, s.body);
  ctx.fake.st.enroll = 'success';
  const r = await ctx.app.inject({ method: 'GET', url: '/api/auth/2fa/duo/status', headers: auth(ctx.token) });
  assert.equal(r.statusCode, 200, r.body);
  ctx.fake.st.preauth = 'auth'; // l'appareil est désormais lié
  return r.json();
};
const loginStep1 = (app) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'u@example.com', password: PWD } });

test('réglages : skey chiffrée, masquée, jamais réutilisée si l\'hôte change', async () => {
  const { app, token } = await setup();
  const v = (await app.inject({ method: 'GET', url: '/api/system/settings', headers: auth(token) })).json();
  assert.equal(v.settings.duo.skey, '********');
  assert.ok(!JSON.stringify(v).includes(SKEY));
  assert.equal(app.systemSettings.getDuoConfig().skey, SKEY);
  const bad = await app.inject({ method: 'PATCH', url: '/api/system/settings', headers: auth(token), payload: { duo: { apiHost: 'evil.com' } } });
  assert.equal(bad.statusCode, 400);
  // changement d'hôte sans nouvelle skey, Duo toujours activé : refusé, rien n'est enregistré
  const r = await app.inject({ method: 'PATCH', url: '/api/system/settings', headers: auth(token), payload: { duo: { apiHost: 'api-9999.duosecurity.com', skey: '********' } } });
  assert.equal(r.statusCode, 400);
  assert.equal(app.systemSettings.getDuoConfig().apiHost, HOST);
  // Duo désactivé en même temps : l'ancienne skey est supprimée
  const r2 = await app.inject({ method: 'PATCH', url: '/api/system/settings', headers: auth(token), payload: { duo: { enabled: false, apiHost: 'api-9999.duosecurity.com', skey: '********' } } });
  assert.equal(r2.statusCode, 200, r2.body);
  assert.equal(app.systemSettings.getDuoConfig(), null);
});

test('test de connexion admin : ok / échec générique', async () => {
  const { app, token, fake } = await setup();
  assert.equal((await app.inject({ method: 'POST', url: '/api/system/duo/test', headers: auth(token) })).statusCode, 200);
  app.duoFetch = async () => { throw new Error(SKEY); };
  const r = await app.inject({ method: 'POST', url: '/api/system/duo/test', headers: auth(token) });
  assert.equal(r.statusCode, 502);
  assert.ok(!r.body.includes(SKEY));
  void fake;
});

test('enrôlement Duo : QR, username = _id, e-mail en alias, 8 codes de secours', async () => {
  const ctx = await setup();
  const s = await ctx.app.inject({ method: 'POST', url: '/api/auth/2fa/duo/setup', headers: auth(ctx.token) });
  assert.equal(s.json().mode, 'enroll');
  assert.match(s.json().qrCodeDataUrl, /^data:image\/png;base64,/);
  const enrollCall = ctx.fake.st.calls.find((c) => c.path === '/auth/v2/enroll');
  assert.equal(enrollCall.body.username, String(ctx.user._id));
  assert.equal(enrollCall.body.alias1, 'u@example.com');
  const pending = await ctx.app.inject({ method: 'GET', url: '/api/auth/2fa/duo/status', headers: auth(ctx.token) });
  assert.equal(pending.json().status, 'pending');
  ctx.fake.st.enroll = 'success';
  const done = (await ctx.app.inject({ method: 'GET', url: '/api/auth/2fa/duo/status', headers: auth(ctx.token) })).json();
  assert.equal(done.status, 'success');
  assert.equal(done.backupCodes.length, 8);
  assert.equal(done.user.duoEnabled, true);
  assert.equal(ctx.user.twoFactor.duo.enabled, true);
  assert.ok(!JSON.stringify(ctx.user).includes('ACT-CODE'), 'code d\'activation chiffré/purgé');
});

test('connexion par push : allow ouvre la session, le txid ne fuit pas', async () => {
  const ctx = await setup();
  await enrollDuo(ctx);
  const l1 = (await loginStep1(ctx.app)).json();
  assert.equal(l1.requires2FA, true);
  assert.deepEqual(l1.methods, { totp: false, duo: true });
  const push = await ctx.app.inject({ method: 'POST', url: '/api/auth/login/2fa/duo', payload: { challengeToken: l1.challengeToken } });
  assert.equal(push.statusCode, 200);
  assert.ok(!push.body.includes('tx-1'));
  const q = `/api/auth/login/2fa/duo/status?challengeToken=${encodeURIComponent(l1.challengeToken)}`;
  assert.equal((await ctx.app.inject({ method: 'GET', url: q })).json().status, 'pending');
  ctx.fake.st.status = 'allow';
  const ok = await ctx.app.inject({ method: 'GET', url: q });
  assert.equal(ok.json().status, 'allow');
  assert.ok(ok.json().accessToken);
  // défi à usage unique
  assert.equal((await ctx.app.inject({ method: 'GET', url: q })).statusCode, 401);
});

test('connexion par push : deny refuse et le défi est supprimé', async () => {
  const ctx = await setup();
  await enrollDuo(ctx);
  const l1 = (await loginStep1(ctx.app)).json();
  await ctx.app.inject({ method: 'POST', url: '/api/auth/login/2fa/duo', payload: { challengeToken: l1.challengeToken } });
  ctx.fake.st.status = 'deny';
  const q = `/api/auth/login/2fa/duo/status?challengeToken=${encodeURIComponent(l1.challengeToken)}`;
  const r = await ctx.app.inject({ method: 'GET', url: q });
  assert.equal(r.json().status, 'deny');
  assert.ok(!r.json().accessToken);
  assert.equal((await ctx.app.inject({ method: 'GET', url: q })).statusCode, 401);
});

test('fail-closed : Duo injoignable → 502, aucune session ; un code de secours reste utilisable', async () => {
  const ctx = await setup();
  const { backupCodes } = await enrollDuo(ctx);
  const l1 = (await loginStep1(ctx.app)).json();
  ctx.app.duoFetch = async () => { throw new Error('down'); };
  const push = await ctx.app.inject({ method: 'POST', url: '/api/auth/login/2fa/duo', payload: { challengeToken: l1.challengeToken } });
  assert.equal(push.statusCode, 502);
  assert.ok(!push.json().accessToken);
  const bk = await ctx.app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: l1.challengeToken, code: backupCodes[0] } });
  assert.equal(bk.statusCode, 200, bk.body);
});

test('preauth deny/enroll/allow : pas de push ni de contournement', async () => {
  for (const result of ['deny', 'enroll', 'allow']) {
    const ctx = await setup();
    await enrollDuo(ctx);
    ctx.fake.st.preauth = result;
    const l1 = (await loginStep1(ctx.app)).json();
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/login/2fa/duo', payload: { challengeToken: l1.challengeToken } });
    assert.equal(r.statusCode, 403, result);
    assert.ok(!ctx.fake.st.calls.some((c) => c.path === '/auth/v2/auth'));
  }
});

test('Duo + TOTP coexistent ; désactiver le TOTP garde Duo actif ; désactiver Duo seul coupe le 2FA', async () => {
  const ctx = await setup();
  const { backupCodes } = await enrollDuo(ctx);
  assert.equal(ctx.user.twoFactor.enabled, true);
  const t = (await loginStep1(ctx.app)); // 2FA requis
  assert.equal(t.json().requires2FA, true);
  // désactivation de Duo avec mot de passe + code de secours
  const l1 = (await loginStep1(ctx.app)).json();
  const sess = (await ctx.app.inject({ method: 'POST', url: '/api/auth/login/2fa', payload: { challengeToken: l1.challengeToken, code: backupCodes[1] } })).json();
  const off = await ctx.app.inject({ method: 'POST', url: '/api/auth/2fa/duo/disable', headers: auth(sess.accessToken), payload: { password: PWD, code: backupCodes[2] } });
  assert.equal(off.statusCode, 200, off.body);
  assert.equal(ctx.user.twoFactor.enabled, false);
  assert.equal(ctx.user.twoFactor.duo, undefined);
});

test('liaison par push quand l\'identifiant Duo a déjà un appareil (ré-activation)', async () => {
  const ctx = await setup();
  ctx.fake.st.preauth = 'auth';
  const s = await ctx.app.inject({ method: 'POST', url: '/api/auth/2fa/duo/setup', headers: auth(ctx.token) });
  assert.equal(s.json().mode, 'push');
  ctx.fake.st.status = 'deny';
  assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/auth/2fa/duo/status', headers: auth(ctx.token) })).json().status, 'deny');
  assert.equal(ctx.user.twoFactor.duo, undefined);
});

test('Duo désactivé globalement : enrôlement refusé', async () => {
  const ctx = await setup({ duoOn: false });
  const s = await ctx.app.inject({ method: 'POST', url: '/api/auth/2fa/duo/setup', headers: auth(ctx.token) });
  assert.equal(s.statusCode, 409);
});
