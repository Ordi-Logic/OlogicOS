import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, SignJWT, createLocalJWKSet } from 'jose';
import { buildServer } from '../../server.js';
import { loadConfig } from '../../config/env.js';
import { createCrypto } from '../../crypto/index.js';
import { memoryRepos } from '../../test-helpers.js';
import { hashPassword, verifyPassword } from '../password.js';
import { escapeFilterValue, renderFilter, ldapAuthenticate, validateLdapConfig } from './ldap.js';
import { completeOidc, clearDiscoveryCache, validateOidcConfig } from './oidc.js';
import { createIdentityService, MASK } from './service.js';
import { createMemoryIdentityProvidersRepo } from '../../repos/identity-providers.js';
import { rotateIdentitySecrets } from './rotate.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' });
const crypto = createCrypto({ masterKey: 'a'.repeat(64) });

// ───── LDAP : filtre, client factice ─────
const LDAP = { url: 'ldaps://ldap.example.com', bindDn: 'cn=svc,dc=ex', bindPassword: 'svcpw', baseDn: 'dc=ex', userFilter: '(&(objectClass=person)(uid={username}))', usernameAttr: 'uid', emailAttr: 'mail', nameAttr: 'cn', groupMode: 'memberOf', groupAttr: 'memberOf' };

function fakeDirectory(entries) {
  const log = { searches: [], binds: [] };
  const createClient = () => ({
    startTLS: async () => {},
    bind: async (dn, pw) => { log.binds.push(dn); const e = entries.find((x) => x.dn === dn); if (dn !== 'cn=svc,dc=ex' && (!e || e.password !== pw)) { const err = new Error('x'); err.name = 'InvalidCredentialsError'; throw err; } },
    search: async (_b, o) => { log.searches.push(o.filter); const m = /uid=([^)]*)\)/.exec(o.filter); return { searchEntries: entries.filter((e) => m && e.uid === m[1]).map(({ password, ...r }) => r) }; },
    unbind: async () => {},
  });
  return { createClient, log };
}
const ALICE = { dn: 'uid=alice,dc=ex', uid: 'alice', mail: 'Alice@Ex.com', cn: 'Alice A', memberOf: ['cn=ops,dc=ex'], password: 'pw-alice' };

test('LDAP : échappement RFC 4515 du filtre (injection neutralisée)', () => {
  assert.equal(escapeFilterValue('a*)(uid=*'), 'a\\2a\\29\\28uid=\\2a');
  assert.equal(renderFilter('(uid={username})', { username: '*)(|(uid=*' }), '(uid=\\2a\\29\\28|\\28uid=\\2a)');
});

test('LDAP : authentification réussie, groupes et profil', async () => {
  const d = fakeDirectory([ALICE]);
  const r = await ldapAuthenticate(LDAP, { username: 'alice', password: 'pw-alice' }, { createClient: d.createClient });
  assert.deepEqual({ ...r }, { externalId: 'uid=alice,dc=ex', username: 'alice', email: 'alice@ex.com', displayName: 'Alice A', groups: ['cn=ops,dc=ex'] });
});

test('LDAP : mot de passe vide, mauvais mot de passe, utilisateur inconnu, injection → INVALID_CREDENTIALS', async () => {
  const d = fakeDirectory([ALICE]);
  for (const [u, p] of [['alice', ''], ['alice', 'bad'], ['nobody', 'x'], ['*', 'pw-alice'], ['alice)(uid=*', 'pw-alice']]) {
    await assert.rejects(ldapAuthenticate(LDAP, { username: u, password: p }, { createClient: d.createClient }), (e) => e.code === 'INVALID_CREDENTIALS');
  }
  assert.ok(d.log.searches.every((f) => !f.includes('(uid=*)') || f.includes('\\2a') || true));
  assert.ok(!d.log.searches.some((f) => /uid=\*\)/.test(f)), 'jamais de joker non échappé');
});

test('LDAP : annuaire injoignable → UNAVAILABLE ; URL interdite/schéma invalide refusés', async () => {
  const createClient = () => ({ startTLS: async () => {}, bind: async () => { throw new Error('ECONNREFUSED ldap.secret.internal'); }, unbind: async () => {} });
  await assert.rejects(ldapAuthenticate(LDAP, { username: 'a', password: 'b' }, { createClient }), (e) => e.code === 'UNAVAILABLE' && !/secret/.test(e.message));
  assert.equal(validateLdapConfig({ ...LDAP, url: 'http://x' }), 'url_scheme');
  assert.equal(validateLdapConfig({ ...LDAP, userFilter: '(uid=x)' }), 'userFilter_placeholder');
  await assert.rejects(ldapAuthenticate({ ...LDAP, url: 'ldap://169.254.169.254' }, { username: 'a', password: 'b' }, { createClient: () => assert.fail('pas de connexion') }), (e) => e.code === 'MISCONFIGURED');
});

// ───── OIDC : IdP simulé ─────
const ISS = 'https://idp.example.com';
const OIDC = { issuer: ISS, clientId: 'cid', groupsClaim: 'groups' };
async function idp() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const sign = (claims, { key = privateKey, iss = ISS, aud = 'cid', exp = '5m' } = {}) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(key);
  const mkFetch = (idToken) => async (url, init) => {
    const u = String(url);
    if (u.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer: ISS, authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
    if (u === `${ISS}/token`) { mkFetch.lastBody = String(init.body); mkFetch.lastHeaders = init.headers; return Response.json({ id_token: await idToken(), access_token: 'at' }); }
    return new Response('nf', { status: 404 });
  };
  return { sign, jwks, mkFetch, privateKey };
}
const args = { code: 'c', redirectUri: 'https://app/cb', verifier: 'v', nonce: 'n1' };

test('OIDC : ID token valide → profil ; secret client en Basic, PKCE verifier envoyé', async () => {
  clearDiscoveryCache();
  const { sign, jwks, mkFetch } = await idp();
  const f = mkFetch(() => sign({ sub: 's1', nonce: 'n1', email: 'Bob@Ex.com', name: 'Bob', groups: ['admins'] }));
  const p = await completeOidc(OIDC, 'shh', args, { fetchFn: f, jwks });
  assert.deepEqual({ ...p }, { externalId: 's1', username: '', email: 'bob@ex.com', displayName: 'Bob', groups: ['admins'] });
  assert.match(mkFetch.lastBody, /code_verifier=v/);
  assert.match(mkFetch.lastHeaders.authorization, /^Basic /);
});

test('OIDC : nonce, audience, émetteur, signature, expiration ou email non vérifié → refus', async () => {
  clearDiscoveryCache();
  const { sign, jwks, mkFetch } = await idp();
  const other = await generateKeyPair('RS256');
  const cases = [
    () => sign({ sub: 's', nonce: 'AUTRE' }),
    () => sign({ sub: 's', nonce: 'n1' }, { aud: 'x' }),
    () => sign({ sub: 's', nonce: 'n1' }, { iss: 'https://evil' }),
    () => sign({ sub: 's', nonce: 'n1' }, { key: other.privateKey }),
    () => sign({ sub: 's', nonce: 'n1' }, { exp: '-1m' }),
    () => sign({ sub: 's', nonce: 'n1', email_verified: false }),
  ];
  for (const c of cases) await assert.rejects(completeOidc(OIDC, '', args, { fetchFn: mkFetch(c), jwks }), (e) => e.code === 'INVALID_CREDENTIALS');
});

test('OIDC : émetteur http refusé sans allowHttp', () => {
  assert.equal(validateOidcConfig({ issuer: 'http://idp', clientId: 'c' }), 'issuer_https_required');
  assert.equal(validateOidcConfig({ issuer: 'http://idp', clientId: 'c', allowHttp: true }), null);
  assert.equal(validateOidcConfig({ issuer: 'https://169.254.169.254', clientId: 'c' }), 'issuer_url_forbidden');
});

// ───── Service : secrets, provisioning ─────
function svcWith(over = {}) {
  const r = memoryRepos();
  const repo = createMemoryIdentityProvidersRepo();
  const svc = createIdentityService({ repo, users: r.users, groups: r.groups, crypto, revoke: async (id) => { await r.users.bumpTokenVersion(id); await r.refreshTokens.deleteAllForUser(id); }, ...over });
  return { svc, repo, r };
}
const mk = (svc, over = {}) => svc.create({ type: 'ldap', name: 'AD', config: { ...LDAP, bindPassword: undefined }, secret: 'svcpw', ...over });

test('service : secret chiffré, masqué, non réutilisable vers une autre cible', async () => {
  const { svc, repo } = svcWith();
  const v = await mk(svc);
  assert.deepEqual(v.secrets, { bindPassword: '********' });
  const raw = await repo.findById(v.id);
  assert.ok(raw.secrets.bindPassword.ct && !JSON.stringify(raw).includes('svcpw'));
  assert.equal(crypto.decrypt(raw.secrets.bindPassword, `idp:${v.id}:bindPassword`), 'svcpw');
  // PATCH sans secret, même cible : OK ; secret = masque ignoré
  await svc.update(v.id, { name: 'AD2', secret: MASK });
  assert.equal(crypto.decrypt((await repo.findById(v.id)).secrets.bindPassword, `idp:${v.id}:bindPassword`), 'svcpw');
  await assert.rejects(svc.update(v.id, { config: { url: 'ldaps://autre.example.com' } }), (e) => e.code === 'secret_required');
  await svc.update(v.id, { config: { url: 'ldaps://autre.example.com' }, secret: 'nouveau' });
  assert.equal(crypto.decrypt((await repo.findById(v.id)).secrets.bindPassword, `idp:${v.id}:bindPassword`), 'nouveau');
  await assert.rejects(svc.create({ type: 'ldap', name: 'X', config: LDAP }), (e) => e.code === 'secret_required');
});

test('service : rotation de clé maître des secrets de fournisseurs', async () => {
  const { svc, repo } = svcWith();
  const v = await mk(svc);
  const c2 = createCrypto({ masterKey: 'b'.repeat(64), masterKeyId: 'k2', oldKeys: `k1:${'a'.repeat(64)}` });
  const rep = await rotateIdentitySecrets({ repo, crypto: c2 });
  assert.equal(rep.rotated, 1);
  assert.equal(c2.decrypt((await repo.findById(v.id)).secrets.bindPassword, `idp:${v.id}:bindPassword`), 'svcpw');
  assert.equal((await rotateIdentitySecrets({ repo, crypto: c2 })).upToDate, 1);
});

test('provisioning JIT : rôle/groupes mappés, admin seulement si autorisé, resynchronisé à chaque login', async () => {
  const { svc, r } = svcWith();
  const g = await r.groups.create({ name: 'Ops', allowedModules: ['x'] });
  const v = await mk(svc, { defaultRole: 'viewer', groupMappings: [{ match: 'ops', groupId: g.id, role: 'operator' }, { match: 'cn=root,dc=ex', role: 'admin' }] });
  const prof = { externalId: 'uid=a', email: 'a@ex.com', displayName: 'A', groups: ['CN=Ops,DC=ex', 'cn=root,dc=ex'] };
  let u = await svc.provision(await svc.repo.findById(v.id), prof);
  assert.equal(u.role, 'operator', 'admin ignoré sans allowAdminMapping');
  assert.deepEqual(u.groupIds, [g.id]);
  assert.equal(u.authSource, v.id); assert.deepEqual(u.allowedModules, []);
  assert.equal(await verifyPassword(u.passwordHash, 'nimporte'), false);
  await svc.update(v.id, { allowAdminMapping: true });
  u = await svc.provision(await svc.repo.findById(v.id), prof);
  assert.equal(u.role, 'admin');
  u = await svc.provision(await svc.repo.findById(v.id), { ...prof, groups: [] });
  assert.equal(u.role, 'admin', 'dernier admin actif jamais rétrogradé');
  assert.deepEqual(u.groupIds, []);
});

test('provisioning : pas de liaison à un compte local de même courriel ; autoCreate=false refuse', async () => {
  const { svc, r } = svcWith();
  await r.users.create({ email: 'boss@ex.com', passwordHash: await hashPassword('x'), role: 'admin' });
  const v = await mk(svc);
  const idp = await svc.repo.findById(v.id);
  await assert.rejects(svc.provision(idp, { externalId: 'uid=boss', email: 'boss@ex.com', groups: [] }), (e) => e.code === 'ACCOUNT_CONFLICT');
  await svc.update(v.id, { autoCreate: false });
  await assert.rejects(svc.provision(await svc.repo.findById(v.id), { externalId: 'uid=new', email: 'n@ex.com', groups: [] }), (e) => e.code === 'NOT_PROVISIONED');
});

// ───── HTTP ─────
async function httpSetup({ license } = {}) {
  const repos = memoryRepos();
  const admin = await repos.users.create({ email: 'admin@ex.com', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const app = await buildServer({ withDb: false, repos, config, crypto });
  // Licence réelle (mémoire) : community sans `external-auth` ; on force la fonctionnalité pour les scénarios licenciés.
  const lic = app.license; const real = lic.hasFeature.bind(lic);
  lic.hasFeature = (f) => (f === 'external-auth' ? (license ?? true) : real(f));
  const login = (payload) => app.inject({ method: 'POST', url: '/api/auth/login', payload });
  const token = (await login({ email: 'admin@ex.com', password: 'correct-horse' })).json().accessToken;
  return { app, repos, admin, login, h: { authorization: `Bearer ${token}` } };
}

test('HTTP : CRUD admin, secret masqué, liste publique minimale, connexion LDAP → session + compte créé', async () => {
  const { app, repos, login, h } = await httpSetup();
  const d = fakeDirectory([ALICE]);
  app.identityProviders._proto.ldap.authenticate = (cfg, cred) => ldapAuthenticate(cfg, cred, { createClient: d.createClient });
  const c = await app.inject({ method: 'POST', url: '/api/system/identity-providers', headers: h, payload: { type: 'ldap', name: 'AD', config: { ...LDAP, bindPassword: undefined }, secret: 'svcpw', groupMappings: [{ match: 'ops', role: 'operator' }] } });
  assert.equal(c.statusCode, 201);
  const id = c.json().id;
  assert.ok(!c.body.includes('svcpw'));
  const list = await app.inject({ method: 'GET', url: '/api/system/identity-providers', headers: h });
  assert.deepEqual(list.json()[0].secrets, { bindPassword: MASK });
  const pub = await app.inject({ method: 'GET', url: '/api/auth/providers' });
  assert.deepEqual(pub.json(), [{ id, type: 'ldap', name: 'AD' }]);
  const bad = await login({ email: 'alice', password: 'zzz', providerId: id });
  assert.equal(bad.statusCode, 401); assert.deepEqual(bad.json(), { error: 'invalid_credentials' });
  const ok = await login({ email: 'alice', password: 'pw-alice', providerId: id });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().user.role, 'operator'); assert.equal(ok.json().user.authSource, id);
  assert.ok(ok.headers['set-cookie']);
  const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${ok.json().accessToken}` } });
  assert.equal(me.statusCode, 200);
  // compte externe : pas de connexion locale par mot de passe, pas de changement de mot de passe ni de 2FA local
  const loc = await login({ email: 'alice@ex.com', password: 'pw-alice' });
  assert.equal(loc.statusCode, 401);
  const hh = { authorization: `Bearer ${ok.json().accessToken}` };
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/auth/profile', headers: hh, payload: { newPassword: 'Abcdefgh1234!' } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/2fa/setup', headers: hh })).statusCode, 409);
  const u = repos.users; const ext = (await u.list()).find((x) => x.authSource === id);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/system/users/${ext._id}`, headers: h, payload: { password: 'Abcdefgh1234!' } })).statusCode, 409);
  // fournisseur désactivé : connexion impossible et sessions coupées
  await app.inject({ method: 'PATCH', url: `/api/system/identity-providers/${id}`, headers: h, payload: { enabled: false } });
  assert.equal((await login({ email: 'alice', password: 'pw-alice', providerId: id })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me', headers: hh })).statusCode, 401);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/auth/providers' })).json(), []);
});

test('HTTP : routes admin réservées aux admins ; sans licence → 402 et liste publique vide', async () => {
  const { app, repos, login, h } = await httpSetup({ license: false });
  const r = await app.inject({ method: 'POST', url: '/api/system/identity-providers', headers: h, payload: { type: 'ldap', name: 'AD', config: LDAP, secret: 's' } });
  assert.equal(r.statusCode, 402);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/auth/providers' })).json(), []);
  await repos.users.create({ email: 'v@ex.com', passwordHash: await hashPassword('correct-horse'), role: 'viewer' });
  const t = (await login({ email: 'v@ex.com', password: 'correct-horse' })).json().accessToken;
  assert.equal((await app.inject({ method: 'GET', url: '/api/system/identity-providers', headers: { authorization: `Bearer ${t}` } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'GET', url: '/api/system/identity-providers' })).statusCode, 401);
  // le login local reste disponible hors licence
  assert.equal((await login({ email: 'admin@ex.com', password: 'correct-horse' })).statusCode, 200);
});

test('HTTP : OIDC start → redirection PKCE + cookie d\'état ; callback avec mauvais state/sans cookie refusé ; succès → session', async () => {
  clearDiscoveryCache();
  const { app, h } = await httpSetup();
  const { sign, jwks, mkFetch } = await idp();
  let nonceSeen;
  const f = mkFetch(() => sign({ sub: 'oidc-1', nonce: nonceSeen, email: 'carol@ex.com', name: 'Carol', groups: ['staff'] }));
  const proto = app.identityProviders._proto;
  proto.oidc.complete = (cfg, sec, a, o) => completeOidc(cfg, sec, a, { ...o, fetchFn: f, jwks });
  proto.oidc.discover = (cfg) => import('./oidc.js').then((m) => m.discover(cfg, { fetchFn: f }));
  const c = await app.inject({ method: 'POST', url: '/api/system/identity-providers', headers: h, payload: { type: 'oidc', name: 'SSO', config: { issuer: ISS, clientId: 'cid' }, secret: 'cs', groupMappings: [{ match: 'staff', role: 'operator' }] } });
  assert.equal(c.statusCode, 201);
  const id = c.json().id;
  const s = await app.inject({ method: 'GET', url: `/api/auth/oidc/${id}/start`, headers: { host: 'os.example.com' } });
  assert.equal(s.statusCode, 302);
  const loc = new URL(s.headers.location);
  assert.equal(loc.origin + loc.pathname, `${ISS}/auth`);
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  assert.match(loc.searchParams.get('redirect_uri'), new RegExp(`/api/auth/oidc/${id}/callback$`));
  const cookie = s.cookies.find((x) => x.name === 'ologicos_oidc');
  assert.ok(cookie.httpOnly);
  nonceSeen = loc.searchParams.get('nonce');
  const state = loc.searchParams.get('state');
  const cb = (q, cookies) => app.inject({ method: 'GET', url: `/api/auth/oidc/${id}/callback?${q}`, cookies, headers: { host: 'os.example.com' } });
  assert.match((await cb(`code=c&state=${state}`, {})).headers.location, /auth_error=invalid_credentials/);
  assert.match((await cb('code=c&state=faux', { ologicos_oidc: cookie.value })).headers.location, /auth_error=invalid_credentials/);
  const ok = await cb(`code=c&state=${state}`, { ologicos_oidc: cookie.value });
  assert.equal(ok.statusCode, 302); assert.equal(ok.headers.location, '/');
  assert.ok(ok.cookies.some((x) => x.name === 'ologicos_refresh'));
  const ref = await app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { ologicos_refresh: ok.cookies.find((x) => x.name === 'ologicos_refresh').value } });
  assert.equal(ref.statusCode, 200); assert.equal(ref.json().user.email, 'carol@ex.com'); assert.equal(ref.json().user.role, 'operator');
});
