import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * Règles du fournisseur SSO : applications, droits d'accès, jetons opaques (hachés en base) et identité transmise.
 * Un jeton reste valide tant que le compte est actif, que sa `tokenVersion` n'a pas changé, que la session OlogicOS
 * d'origine (`sid`) existe et que l'application autorise toujours l'utilisateur : tout est revérifié à chaque usage.
 */
export const FEATURE = 'sso-provider';
export const CLIENT_TYPES = ['confidential', 'public', 'forward'];
export const TTL = { request: 600, code: 60, access: 3600, refresh: 30 * 86_400, forward: 12 * 3600 };

export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const sameHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const idpError = (code, status = 400) => Object.assign(new Error(code), { code, status });

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** URL http(s) sans identifiants ni fragment, ou `null`. */
export function webUrl(value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.hash ? u : null;
}

/** HTTPS exigé, sauf sur la machine locale (essais). */
export const secureEnough = (u) => !!u && (u.protocol === 'https:' || LOCAL_HOSTS.has(u.hostname));

/** Chemin relatif sûr pour un retour après connexion (jamais un autre hôte). */
export function safePath(value) {
  return typeof value === 'string' && value.length <= 1024 && /^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/.test(value) ? value : '/';
}

export function createIdpService({ repo, users, groups = null, refreshTokens, licensed, publicUrl, now = () => Date.now() }) {
  const inSeconds = (s) => new Date(now() + s * 1000);

  /** Émetteur : `general.publicUrl`, jamais l'en-tête Host. `null` si absent ou non HTTPS. */
  function issuer() {
    const u = webUrl(publicUrl() || '');
    return secureEnough(u) && !u.search ? u.toString().replace(/\/+$/, '') : null;
  }

  function ready() {
    if (!licensed()) throw idpError('LICENSE_FEATURE_REQUIRED', 402);
    const iss = issuer();
    if (!iss) throw idpError('PUBLIC_URL_REQUIRED', 409);
    return iss;
  }

  // ───── Applications ─────
  function normalizeClient(body) {
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 60) throw idpError('invalid_name');
    if (!CLIENT_TYPES.includes(body.type)) throw idpError('invalid_type');
    const uris = (list) => [...new Set((list ?? []).map((v) => String(v).trim()).filter(Boolean))];
    const redirectUris = body.type === 'forward' ? [] : uris(body.redirectUris);
    const postLogoutRedirectUris = body.type === 'forward' ? [] : uris(body.postLogoutRedirectUris);
    if (body.type !== 'forward' && !redirectUris.length) throw idpError('redirect_uri_required');
    if (redirectUris.length > 20 || postLogoutRedirectUris.length > 20 || [...redirectUris, ...postLogoutRedirectUris].some((v) => v.length > 2048 || !webUrl(v))) throw idpError('invalid_redirect_uri');
    let appUrl = null;
    if (body.type === 'forward') {
      const u = webUrl(String(body.appUrl ?? '').trim());
      if (!secureEnough(u) || u.pathname !== '/' || u.search) throw idpError('invalid_app_url');
      appUrl = u.origin;
    }
    const ids = (list) => [...new Set((list ?? []).map(String))];
    return {
      name, type: body.type, redirectUris, postLogoutRedirectUris, appUrl,
      allowedUserIds: ids(body.allowedUserIds), allowedGroupIds: ids(body.allowedGroupIds),
      enabled: body.enabled !== false, emailVerified: body.emailVerified === true,
    };
  }

  const clientView = ({ secretHash, ...c }) => ({ ...c, hasSecret: !!secretHash });

  async function createClient(body) {
    const doc = normalizeClient(body);
    const secret = doc.type === 'confidential' ? newToken() : null;
    const saved = await repo.clients.insert({ ...doc, secretHash: secret ? sha256(secret) : null });
    return { client: clientView(saved), ...(secret ? { secret } : {}) };
  }

  async function updateClient(id, body) {
    const current = await repo.clients.findById(id);
    if (!current) throw idpError('not_found', 404);
    const doc = normalizeClient({ ...current, ...body, type: current.type });
    const saved = await repo.clients.update(id, doc);
    // Les jetons en cours ne survivent pas à un changement de configuration.
    await repo.grants.removeByClient(id);
    return { client: clientView(saved) };
  }

  async function regenerateSecret(id) {
    const current = await repo.clients.findById(id);
    if (!current) throw idpError('not_found', 404);
    if (current.type !== 'confidential') throw idpError('invalid_type');
    const secret = newToken();
    const saved = await repo.clients.update(id, { secretHash: sha256(secret) });
    await repo.grants.removeByClient(id);
    return { client: clientView(saved), secret };
  }

  async function removeClient(id) {
    if (!(await repo.clients.remove(id))) throw idpError('not_found', 404);
    await repo.grants.removeByClient(id);
  }

  async function activeClient(id) {
    const c = typeof id === 'string' && id.length <= 64 ? await repo.clients.findById(id) : null;
    return c?.enabled ? c : null;
  }

  // ───── Comptes ─────
  /** Liste vide = personne : l'accès est toujours accordé explicitement, administrateurs compris. */
  const allows = (client, user) => (client.allowedUserIds ?? []).includes(String(user._id))
    || (user.groupIds ?? []).some((g) => (client.allowedGroupIds ?? []).includes(String(g)));

  async function sessionAlive(sid) {
    if (!sid) return false;
    if (await refreshTokens.hasSid(sid)) return true;
    // La rotation du jeton de session retire l'ancien avant d'écrire le nouveau : second essai.
    await new Promise((r) => { setTimeout(r, 150); });
    return refreshTokens.hasSid(sid);
  }

  /** Utilisateur du grant s'il a toujours le droit d'utiliser l'application, sinon `null`. */
  async function userOf(grant, client) {
    const u = await users.findById(grant.userId);
    if (!u || u.isActive === false || u.serviceOnly === true || u.tokenVersion !== grant.tv) return null;
    if (!allows(client, u) || !(await sessionAlive(grant.sid))) return null;
    return u;
  }

  async function profile(user) {
    const list = user.groupIds?.length && groups ? await groups.findByIds(user.groupIds) : [];
    return {
      sub: String(user._id),
      email: user.email,
      name: user.displayName || String(user.email).split('@')[0],
      preferredUsername: user.username || user.email,
      groups: list.map((g) => g.name),
      role: user.role,
    };
  }

  /** Claims OIDC selon les portées demandées. */
  async function claimsFor(user, client, scope) {
    const p = await profile(user);
    const s = new Set(String(scope).split(' '));
    return {
      sub: p.sub,
      ...(s.has('email') ? { email: p.email, email_verified: client.emailVerified === true } : {}),
      ...(s.has('profile') ? { name: p.name, preferred_username: p.preferredUsername, locale: user.locale } : {}),
      ...(s.has('profile') || s.has('groups') ? { groups: p.groups, ologicos_role: p.role } : {}),
    };
  }

  // ───── Jetons ─────
  async function issue(kind, data, ttl = TTL[kind]) {
    const token = newToken();
    await repo.grants.insert({ ...data, kind, hash: sha256(token), family: data.family ?? randomUUID(), expiresAt: inSeconds(ttl) });
    return token;
  }

  return {
    repo, issuer, ready, licensed, normalizeClient, clientView, createClient, updateClient, regenerateSecret, removeClient,
    activeClient, allows, userOf, profile, claimsFor, issue,
    find: (kind, token) => repo.grants.find(kind, sha256(token)),
    claim: (kind, token) => repo.grants.claim(kind, sha256(token)),
    drop: (kind, token) => repo.grants.remove(kind, sha256(token)),
    dropFamily: (family) => repo.grants.removeFamily(family),
  };
}
