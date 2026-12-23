import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ExternalAuthError } from './errors.js';
import { validateHttpUrl, assertSafeHost } from '../../integrations/net-guard.js';

const b64url = (b) => Buffer.from(b).toString('base64url');
export const newPkce = () => { const verifier = b64url(randomBytes(48)); return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }; };
export const newToken = () => b64url(randomBytes(24));

/** Valide la configuration OIDC. Retourne un code ou `null`. HTTPS exigé sauf `allowHttp` (réseau de test). */
export function validateOidcConfig(c) {
  const bad = validateHttpUrl(c?.issuer);
  if (bad) return `issuer_${bad}`;
  if (new URL(c.issuer).protocol !== 'https:' && c.allowHttp !== true) return 'issuer_https_required';
  if (typeof c.clientId !== 'string' || !c.clientId.trim()) return 'clientId_required';
  return null;
}

async function safeFetch(url, init, fetchFn) {
  const u = new URL(url);
  if (validateHttpUrl(url)) throw new ExternalAuthError('MISCONFIGURED', 500);
  await assertSafeHost(u.hostname).catch(() => { throw new ExternalAuthError('MISCONFIGURED', 500); });
  try {
    const res = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(8000), ...init });
    return res;
  } catch { throw new ExternalAuthError('UNAVAILABLE', 502); }
}

const metaCache = new Map();
/** Document de découverte `.well-known/openid-configuration` (cache 10 min), l'émetteur annoncé doit correspondre exactement. */
export async function discover(cfg, { fetchFn = fetch, now = Date.now, fresh = false } = {}) {
  const key = cfg.issuer;
  const hit = metaCache.get(key);
  if (!fresh && hit && now() - hit.at < 600_000) return hit.meta;
  const url = `${cfg.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  const res = await safeFetch(url, { headers: { accept: 'application/json' } }, fetchFn);
  if (!res.ok) throw new ExternalAuthError('UNAVAILABLE', 502);
  const meta = await res.json().catch(() => null);
  if (!meta || meta.issuer?.replace(/\/+$/, '') !== cfg.issuer.replace(/\/+$/, '')) throw new ExternalAuthError('MISCONFIGURED', 502);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    if (typeof meta[k] !== 'string' || (validateHttpUrl(meta[k]) && cfg.allowHttp !== true) || (new URL(meta[k]).protocol !== 'https:' && cfg.allowHttp !== true)) throw new ExternalAuthError('MISCONFIGURED', 502);
  }
  metaCache.set(key, { at: now(), meta });
  return meta;
}
export const clearDiscoveryCache = () => metaCache.clear();

/** URL de redirection vers l'IdP (code + PKCE S256 + state + nonce). */
export function buildAuthUrl(cfg, meta, { redirectUri, state, nonce, challenge, forceLogin = false }) {
  const u = new URL(meta.authorization_endpoint);
  u.search = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: redirectUri, scope: cfg.scopes || 'openid profile email',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
  }).toString();
  if (forceLogin) u.searchParams.set('prompt', 'login');
  return u.toString();
}

const claimStr = (v) => (Array.isArray(v) ? String(v[0] ?? '') : v === undefined || v === null ? '' : String(v));

/**
 * Échange le code, valide l'ID token (signature JWKS, iss, aud, exp, nonce) et extrait le profil.
 * `jwks` injectable (tests) ; `clientSecret` déchiffré par l'appelant.
 */
export async function completeOidc(cfg, clientSecret, { code, redirectUri, verifier, nonce }, { fetchFn = fetch, jwks } = {}) {
  const meta = await discover(cfg, { fetchFn });
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (clientSecret) {
    if (cfg.clientAuth === 'post') { body.set('client_id', cfg.clientId); body.set('client_secret', clientSecret); } else headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
  } else body.set('client_id', cfg.clientId);
  const res = await safeFetch(meta.token_endpoint, { method: 'POST', headers, body }, fetchFn);
  if (!res.ok) throw new ExternalAuthError('INVALID_CREDENTIALS');
  const tok = await res.json().catch(() => null);
  if (!tok?.id_token) throw new ExternalAuthError('INVALID_CREDENTIALS');
  let claims;
  try {
    const keys = jwks ?? createRemoteJWKSet(new URL(meta.jwks_uri), { timeoutDuration: 8000 });
    ({ payload: claims } = await jwtVerify(tok.id_token, keys, { issuer: meta.issuer, audience: cfg.clientId, algorithms: ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'PS256', 'PS384', 'PS512', 'EdDSA'] }));
  } catch { throw new ExternalAuthError('INVALID_CREDENTIALS'); }
  if (!claims.sub || claims.nonce !== nonce) throw new ExternalAuthError('INVALID_CREDENTIALS');
  const groupsClaim = cfg.groupsClaim || 'groups';
  // Repli sur userinfo quand le jeton ne porte pas le champ (ex. groupes volumineux).
  if (claims[groupsClaim] === undefined && meta.userinfo_endpoint && tok.access_token) {
    const ui = await safeFetch(meta.userinfo_endpoint, { headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/json' } }, fetchFn).catch(() => null);
    const info = ui?.ok ? await ui.json().catch(() => null) : null;
    if (info?.sub === claims.sub) claims = { ...info, ...claims, [groupsClaim]: info[groupsClaim] };
  }
  if (claims.email_verified === false) throw new ExternalAuthError('INVALID_CREDENTIALS');
  const g = claims[groupsClaim];
  return {
    externalId: String(claims.sub),
    username: claimStr(claims[cfg.usernameClaim || 'preferred_username']),
    email: claimStr(claims[cfg.emailClaim || 'email']).toLowerCase(),
    displayName: claimStr(claims[cfg.nameClaim || 'name']),
    groups: (Array.isArray(g) ? g : g ? [g] : []).map(String),
  };
}

/** Test de connexion (admin) : la découverte aboutit-elle ? */
export async function oidcTest(cfg, { fetchFn = fetch } = {}) {
  const bad = validateOidcConfig(cfg);
  if (bad) return { ok: false, code: bad };
  try { await discover({ ...cfg }, { fetchFn, fresh: true }); return { ok: true }; } catch (e) { return { ok: false, code: e.code ?? 'UNAVAILABLE' }; }
}
