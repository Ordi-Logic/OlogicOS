import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { buildServer } from '../../server.js';
import { loadConfig } from '../../config/env.js';
import { createCrypto } from '../../crypto/index.js';
import { memoryRepos } from '../../test-helpers.js';
import { hashPassword } from '../password.js';
import { safePath } from './service.js';
import { rotateIdpKey } from './rotate.js';
import { createIdpRepo } from '../../repos/idp.js';
import { initDb } from '../../config/db-init.js';
import { MongoClient } from 'mongodb';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });
const crypto = createCrypto({ masterKey: 'a'.repeat(64) });
const ISS = 'https://sso.example.com';
const CB = 'https://app.example.com/callback';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const basic = (id, secret) => ({ authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` });
const form = (app, url, body, headers = {}) => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });

async function setup({ licensed = true, publicUrl = ISS } = {}) {
  const repos = memoryRepos();
  if (licensed) delete repos.license;
  const passwordHash = await hashPassword('Passw0rd!Passw0rd');
  const admin = await repos.users.create({ email: 'admin@ex.com', passwordHash, role: 'admin' });
  const bob = await repos.users.create({ email: 'bob@ex.com', passwordHash, role: 'viewer', displayName: 'Bob Émile', username: 'bob' });
  const app = await buildServer({ withDb: false, repos, config, crypto });
  const login = async (email) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'Passw0rd!Passw0rd' } });
    assert.equal(r.statusCode, 200, r.body);
    return { token: r.json().accessToken, cookies: Object.fromEntries(r.cookies.map((c) => [c.name, c.value])) };
  };
  const adminS = await login('admin@ex.com');
  const userS = await login('bob@ex.com');
  if (publicUrl) {
    const r = await app.inject({ method: 'PATCH', url: '/api/system/settings', headers: bearer(adminS.token), payload: { general: { publicUrl } } });
    assert.equal(r.statusCode, 200, r.body);
  }
  const create = (body) => app.inject({ method: 'POST', url: '/api/system/idp/clients', headers: bearer(adminS.token), payload: body });
  return { app, repos, admin, bob, adminS, userS, create };
}

/** Parcours complet jusqu'au code : /oauth/authorize puis validation par l'utilisateur connecté. */
async function authorize(app, session, client, extra = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ client_id: client.id, redirect_uri: CB, response_type: 'code', scope: 'openid profile email offline_access', state: 'st-1', nonce: 'n-1', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...extra });
  const start = await app.inject({ url: `/oauth/authorize?${q}` });
  assert.equal(start.statusCode, 302, start.body);
  const page = new URL(start.headers.location);
  assert.equal(`${page.origin}${page.pathname}`, `${ISS}/authorize`);
  const done = await app.inject({ method: 'POST', url: '/api/idp/authorize', headers: bearer(session.token), payload: { request: page.searchParams.get('request') } });
  return { done, verifier, code: done.statusCode === 200 ? new URL(done.json().redirect).searchParams.get('code') : null };
}

const exchange = (app, client, secret, { code, verifier }, extra = {}) => form(app, '/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: CB, code_verifier: verifier, ...extra }, basic(client.id, secret));

test('OIDC : découverte, authorize, token, userinfo, signature vérifiée contre le JWKS', async () => {
  const { app, bob, userS, create } = await setup();
  const { client, secret } = (await create({ name: 'Grafana', type: 'confidential', redirectUris: [CB], allowedUserIds: [bob._id] })).json();
  assert.ok(secret);
  assert.equal(client.secretHash, undefined);
  const meta = (await app.inject({ url: '/.well-known/openid-configuration', headers: { host: 'evil.test' } })).json();
  assert.equal(meta.issuer, ISS);
  assert.equal(meta.token_endpoint, `${ISS}/oauth/token`);

  const flow = await authorize(app, userS, client);
  const redirect = new URL(flow.done.json().redirect);
  assert.equal(redirect.searchParams.get('state'), 'st-1');
  const r = await exchange(app, client, secret, flow);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.headers['cache-control'], 'no-store');
  const tokens = r.json();
  const jwks = (await app.inject({ url: '/oauth/jwks' })).json();
  assert.equal(jwks.keys[0].d, undefined, 'jamais de partie privée');
  const { payload } = await jwtVerify(tokens.id_token, createLocalJWKSet(jwks), { issuer: ISS, audience: client.id });
  assert.equal(payload.sub, String(bob._id));
  assert.equal(payload.nonce, 'n-1');
  assert.equal(payload.name, 'Bob Émile');
  assert.equal(payload.email_verified, false);

  const info = await app.inject({ url: '/oauth/userinfo', headers: bearer(tokens.access_token) });
  assert.equal(info.json().preferred_username, 'bob');
  assert.equal(info.json().ologicos_role, 'viewer');

  const next = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token }, basic(client.id, secret));
  assert.equal(next.statusCode, 200, next.body);
  // Refresh rejoué : refus, et toute la famille est retirée.
  const replay = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token }, basic(client.id, secret));
  assert.equal(replay.json().error, 'invalid_grant');
  const after = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: next.json().refresh_token }, basic(client.id, secret));
  assert.equal(after.json().error, 'invalid_grant');
  assert.equal((await app.inject({ url: '/oauth/userinfo', headers: bearer(next.json().access_token) })).statusCode, 401);
  await app.close();
});

test('OIDC : refus (adresse inconnue, PKCE, secret, code rejoué, accès, déconnexion, compte désactivé)', async () => {
  const { app, repos, bob, adminS, userS, create } = await setup();
  const { client, secret } = (await create({ name: 'App', type: 'confidential', redirectUris: [CB], allowedUserIds: [bob._id] })).json();
  const bad = await app.inject({ url: `/oauth/authorize?client_id=${client.id}&redirect_uri=https://evil.test/cb&response_type=code&scope=openid` });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.headers.location, undefined);
  const none = await app.inject({ url: `/oauth/authorize?client_id=${client.id}&redirect_uri=${encodeURIComponent(CB)}&response_type=code&scope=openid&prompt=none` });
  assert.equal(new URL(none.headers.location).searchParams.get('error'), 'login_required');

  // Administrateur non listé : refusé comme les autres.
  const denied = await authorize(app, adminS, client);
  assert.equal(denied.done.statusCode, 403);

  const a = await authorize(app, userS, client);
  assert.equal((await exchange(app, client, 'faux', a)).statusCode, 401);
  assert.equal((await exchange(app, client, secret, { code: a.code, verifier: 'v'.repeat(43) })).json().error, 'invalid_grant');
  const b = await authorize(app, userS, client);
  const ok = await exchange(app, client, secret, b);
  assert.equal(ok.statusCode, 200);
  assert.equal((await exchange(app, client, secret, b)).json().error, 'invalid_grant');
  assert.equal((await app.inject({ url: '/oauth/userinfo', headers: bearer(ok.json().access_token) })).statusCode, 401, 'code rejoué : jetons retirés');

  const c = await authorize(app, userS, client);
  const tok = (await exchange(app, client, secret, c)).json();
  await app.inject({ method: 'POST', url: '/api/auth/logout', cookies: userS.cookies });
  assert.equal((await app.inject({ url: '/oauth/userinfo', headers: bearer(tok.access_token) })).statusCode, 401, 'déconnexion');

  const d = await authorize(app, userS, client);
  await repos.users.update(bob._id, { isActive: false });
  assert.equal((await exchange(app, client, secret, d)).json().error, 'invalid_grant');
  await app.close();
});

test('OIDC : client public sans PKCE refusé ; secret jamais accepté à sa place', async () => {
  const { app, bob, userS, create } = await setup();
  const { client, secret } = (await create({ name: 'SPA', type: 'public', redirectUris: [CB], allowedUserIds: [bob._id] })).json();
  assert.equal(secret, undefined);
  const r = await app.inject({ url: `/oauth/authorize?client_id=${client.id}&redirect_uri=${encodeURIComponent(CB)}&response_type=code&scope=openid` });
  assert.equal(new URL(r.headers.location).searchParams.get('error'), 'invalid_request');
  const flow = await authorize(app, userS, client);
  const tok = await form(app, '/oauth/token', { grant_type: 'authorization_code', client_id: client.id, code: flow.code, redirect_uri: CB, code_verifier: flow.verifier });
  assert.equal(tok.statusCode, 200, tok.body);
  await app.close();
});

test('Forward-auth : connexion, en-têtes, état lié au navigateur, déconnexion', async () => {
  const { app, bob, userS, create } = await setup();
  const { client } = (await create({ name: 'Wiki', type: 'forward', appUrl: 'https://wiki.example.com', allowedUserIds: [bob._id] })).json();
  const verify = (cookies = {}, extra = '') => app.inject({ url: `/api/idp/forward/verify/${client.id}${extra}`, cookies, headers: { 'x-forwarded-uri': '/page?x=1' } });
  const anon = await verify();
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.headers.location, `https://wiki.example.com/_ologicos/${client.id}/start?rd=%2Fpage%3Fx%3D1`);
  assert.equal((await verify({}, '?redirect=1')).statusCode, 302);

  const start = await app.inject({ url: `/_ologicos/${client.id}/start?rd=%2Fpage%3Fx%3D1` });
  const state = start.cookies.find((c) => c.name.endsWith('_state'));
  const request = new URL(start.headers.location).searchParams.get('request');
  const done = await app.inject({ method: 'POST', url: '/api/idp/authorize', headers: bearer(userS.token), payload: { request } });
  const cb = new URL(done.json().redirect);
  const back = await app.inject({ url: `${cb.pathname}${cb.search}`, cookies: { [state.name]: state.value } });
  assert.equal(back.statusCode, 302, back.body);
  assert.equal(back.headers.location, 'https://wiki.example.com/page?x=1');
  const session = back.cookies.find((c) => c.name === state.name.replace('_state', ''));
  assert.equal(session.httpOnly, true);
  assert.equal(session.secure, true);
  assert.equal(session.domain, undefined, 'cookie propre au domaine de l\'application');

  const ok = await verify({ [session.name]: session.value });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.headers['remote-user'], 'bob');
  assert.equal(Buffer.from(ok.headers['remote-name'], 'latin1').toString('utf8'), 'Bob Émile');
  await app.inject({ method: 'POST', url: '/api/auth/logout', cookies: userS.cookies });
  assert.equal((await verify({ [session.name]: session.value })).statusCode, 401);
  await app.close();
});

test('Forward-auth : un retour sans le cookie d\'état est refusé', async () => {
  const { app, bob, userS, create } = await setup();
  const { client } = (await create({ name: 'Wiki', type: 'forward', appUrl: 'https://wiki.example.com', allowedUserIds: [bob._id] })).json();
  const start = await app.inject({ url: `/_ologicos/${client.id}/start` });
  const done = await app.inject({ method: 'POST', url: '/api/idp/authorize', headers: bearer(userS.token), payload: { request: new URL(start.headers.location).searchParams.get('request') } });
  const cb = new URL(done.json().redirect);
  assert.equal((await app.inject({ url: `${cb.pathname}${cb.search}` })).statusCode, 403);
  await app.close();
});

test('Licence absente et URL publique manquante : rien n\'est servi', async () => {
  const unlicensed = await setup({ licensed: false });
  assert.equal((await unlicensed.app.inject({ url: '/.well-known/openid-configuration' })).statusCode, 402);
  assert.equal((await unlicensed.create({ name: 'x', type: 'public', redirectUris: [CB] })).statusCode, 402);
  await unlicensed.app.close();
  const noUrl = await setup({ publicUrl: null });
  assert.equal((await noUrl.app.inject({ url: '/.well-known/openid-configuration' })).statusCode, 409);
  await noUrl.app.close();
});

test('Administration réservée aux admins ; validation des applications', async () => {
  const { app, userS, create } = await setup();
  assert.equal((await app.inject({ url: '/api/system/idp/clients', headers: bearer(userS.token) })).statusCode, 403);
  for (const body of [{ name: 'x', type: 'public', redirectUris: [] }, { name: 'x', type: 'public', redirectUris: ['javascript:alert(1)'] }, { name: 'x', type: 'forward', appUrl: 'http://wiki.example.com' }]) {
    assert.equal((await create(body)).statusCode, 400, JSON.stringify(body));
  }
  await app.close();
});

test('Chemin de retour : jamais un autre hôte', () => {
  for (const v of ['//evil.test', '/\\evil.test', 'https://evil.test', '/a\r\nSet-Cookie: x', undefined]) assert.equal(safePath(v), '/');
  assert.equal(safePath('/ok?a=1'), '/ok?a=1');
});

test('Rotation de la clé maître : clé de signature rechiffrée', async () => {
  const { app, repos } = await setup();
  await app.inject({ url: '/oauth/jwks' });
  const next = createCrypto({ masterKey: 'b'.repeat(64), masterKeyId: 'k2', oldKeys: `k1:${'a'.repeat(64)}` });
  assert.equal((await rotateIdpKey({ repo: repos.idp, crypto: next })).rotated, 1);
  assert.equal((await repos.idp.keys.active()).privateKey.v, 'k2');
  assert.equal((await rotateIdpKey({ repo: repos.idp, crypto: next })).upToDate, 1);
  await app.close();
});

const URI = process.env.TEST_MONGO_URI;
test('MongoDB réel : validateurs, consommation unique, révocation par famille', { skip: URI ? false : 'TEST_MONGO_URI non défini' }, async (t) => {
  const client = await MongoClient.connect(URI);
  const db = client.db(`ologicos_test_${randomBytes(5).toString('hex')}`); // base jetable, seule touchée
  t.after(async () => { await db.dropDatabase(); await client.close(); });
  await initDb(db, { info() {}, warn() {} });
  const repo = createIdpRepo(db);
  const c = await repo.clients.insert({ name: 'x', type: 'public', redirectUris: [CB] });
  assert.equal((await repo.clients.findById(c.id)).name, 'x');
  await repo.grants.insert({ kind: 'code', hash: 'h', family: 'f', clientId: c.id, expiresAt: new Date(Date.now() + 60_000) });
  const results = await Promise.all([repo.grants.claim('code', 'h'), repo.grants.claim('code', 'h')]);
  assert.deepEqual(results.map((r) => r.reused).sort(), [false, true]);
  await repo.grants.removeFamily('f');
  assert.equal(await repo.grants.claim('code', 'h'), null);
  const key = { kid: 'k', publicJwk: {}, privateKey: { v: 'k1', iv: 'i', tag: 't', ct: 'c' } };
  await repo.keys.insertActive(key);
  assert.equal((await repo.keys.insertActive({ ...key, kid: 'autre' })).kid, 'k', 'une seule clé active');
});
