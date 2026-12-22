import { lazyDriver } from '../../connectors/lazy.js';
import { ExternalAuthError } from './errors.js';
import { assertSafeHost } from '../../integrations/net-guard.js';

export const LDAP_PRESETS = Object.freeze({
  ad: {
    userFilter: '(&(objectCategory=person)(objectClass=user)(|(sAMAccountName={username})(userPrincipalName={username})))',
    usernameAttr: 'sAMAccountName', emailAttr: 'mail', nameAttr: 'displayName', groupMode: 'memberOf', groupAttr: 'memberOf',
  },
  openldap: {
    userFilter: '(&(objectClass=inetOrgPerson)(uid={username}))',
    usernameAttr: 'uid', emailAttr: 'mail', nameAttr: 'cn', groupMode: 'search', groupBaseDn: '', groupFilter: '(&(objectClass=groupOfNames)(member={dn}))',
  },
});

/** Échappement RFC 4515 d'une valeur insérée dans un filtre (neutralise `* ( ) \ NUL`). */
export const escapeFilterValue = (v) => String(v).replace(/[\\*()\0]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

/** Remplace `{username}` / `{dn}` par des valeurs échappées ; toute autre accolade est laissée telle quelle. */
export const renderFilter = (tpl, vars) => String(tpl).replace(/\{(username|dn)\}/g, (_, k) => escapeFilterValue(vars[k] ?? ''));

const first = (v) => (Array.isArray(v) ? first(v[0]) : v === undefined || v === null ? '' : Buffer.isBuffer(v) ? v.toString('utf8') : String(v));
const list = (v) => (v === undefined || v === null ? [] : (Array.isArray(v) ? v : [v]).map(first).filter(Boolean));

/** Valide la configuration (erreurs = codes). Retourne `null` si correcte. */
export function validateLdapConfig(c) {
  let u;
  try { u = new URL(c?.url); } catch { return 'url_invalid'; }
  if (!['ldap:', 'ldaps:'].includes(u.protocol)) return 'url_scheme';
  if (u.username || u.password) return 'url_credentials';
  for (const k of ['bindDn', 'baseDn', 'userFilter']) if (typeof c[k] !== 'string' || !c[k].trim()) return `${k}_required`;
  if (!c.userFilter.includes('{username}')) return 'userFilter_placeholder';
  if (c.groupMode === 'search' && (!c.groupBaseDn || !c.groupFilter)) return 'groupSearch_required';
  if (c.startTls && u.protocol === 'ldaps:') return 'tls_conflict';
  return null;
}

// ldapts n'est évalué que si un fournisseur LDAP est réellement utilisé (login ou test).
const loadLdapts = lazyDriver('ldapts', () => import('ldapts'));
const defaultFactory = async (opts) => { const { Client } = await loadLdapts(); return new Client(opts); };

function clientOptions(cfg) {
  const timeout = Math.min(Math.max(Number(cfg.timeoutMs) || 8000, 1000), 30000);
  const opts = { url: cfg.url, timeout, connectTimeout: timeout };
  if (cfg.url.startsWith('ldaps:') || cfg.startTls) {
    opts.tlsOptions = { rejectUnauthorized: cfg.tlsRejectUnauthorized !== false };
    if (cfg.caCert) opts.tlsOptions.ca = cfg.caCert;
  }
  return opts;
}

async function open(cfg, factory) {
  const client = await factory(clientOptions(cfg));
  if (cfg.startTls) await client.startTLS(clientOptions(cfg).tlsOptions ?? {});
  return client;
}

const close = (c) => c?.unbind?.().catch(() => {});
const isCredentialError = (e) => e?.name === 'InvalidCredentialsError' || e?.code === 49 || /InvalidCredentials/i.test(e?.name ?? '');

/** Exécute `fn` en convertissant toute panne annuaire en codes génériques. */
async function guarded(fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof ExternalAuthError) throw e;
    if (isCredentialError(e)) throw new ExternalAuthError('INVALID_CREDENTIALS');
    throw new ExternalAuthError('UNAVAILABLE', 502);
  }
}

async function findUser(svc, cfg, username) {
  const { searchEntries } = await svc.search(cfg.baseDn, {
    scope: 'sub', filter: renderFilter(cfg.userFilter, { username }), sizeLimit: 2,
    attributes: ['dn', ...new Set([cfg.usernameAttr, cfg.emailAttr, cfg.nameAttr, cfg.groupMode === 'memberOf' ? (cfg.groupAttr || 'memberOf') : null].filter(Boolean))],
  });
  return searchEntries;
}

async function groupsOf(svc, cfg, entry) {
  if (cfg.groupMode === 'memberOf') return list(entry[cfg.groupAttr || 'memberOf']);
  if (cfg.groupMode === 'search') {
    const { searchEntries } = await svc.search(cfg.groupBaseDn, { scope: 'sub', filter: renderFilter(cfg.groupFilter, { username: first(entry[cfg.usernameAttr]), dn: entry.dn }), attributes: ['dn'] });
    return searchEntries.map((e) => String(e.dn));
  }
  return [];
}

/**
 * Authentifie `username`/`password` : bind du compte de service → recherche de l'utilisateur (filtre échappé) →
 * bind avec le DN trouvé (connexion distincte) → lecture des groupes. Mot de passe vide interdit (bind anonyme « réussi »).
 * Retourne { externalId, username, email, displayName, groups[] } ; lève ExternalAuthError.
 */
export async function ldapAuthenticate(cfg, { username, password }, { createClient = defaultFactory } = {}) {
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password || username.length > 256 || password.length > 512 || username.includes('\0') || password.includes('\0')) {
    throw new ExternalAuthError('INVALID_CREDENTIALS');
  }
  const bad = validateLdapConfig(cfg);
  if (bad) throw new ExternalAuthError('MISCONFIGURED', 500);
  await assertSafeHost(new URL(cfg.url).hostname).catch(() => { throw new ExternalAuthError('MISCONFIGURED', 500); });
  let svc; let usr;
  try {
    return await guarded(async () => {
      svc = await open(cfg, createClient);
      await svc.bind(cfg.bindDn, cfg.bindPassword ?? '');
      const found = await findUser(svc, cfg, username.trim());
      if (found.length !== 1) throw new ExternalAuthError('INVALID_CREDENTIALS');
      const entry = found[0];
      usr = await open(cfg, createClient);
      await usr.bind(String(entry.dn), password);
      const groups = await groupsOf(svc, cfg, entry);
      return {
        externalId: String(entry.dn).toLowerCase(),
        username: first(entry[cfg.usernameAttr]) || username.trim(),
        email: first(entry[cfg.emailAttr]).toLowerCase(),
        displayName: first(entry[cfg.nameAttr]),
        groups,
      };
    });
  } finally { await close(usr); await close(svc); }
}

/** Test de connexion (admin) : bind du compte de service, et recherche facultative d'un utilisateur. Ne retourne que des booléens/codes. */
export async function ldapTest(cfg, { username } = {}, { createClient = defaultFactory } = {}) {
  const bad = validateLdapConfig(cfg);
  if (bad) return { ok: false, code: bad };
  try { await assertSafeHost(new URL(cfg.url).hostname); } catch { return { ok: false, code: 'url_forbidden' }; }
  let svc;
  try {
    return await guarded(async () => {
      svc = await open(cfg, createClient);
      await svc.bind(cfg.bindDn, cfg.bindPassword ?? '');
      if (!username) return { ok: true };
      const found = await findUser(svc, cfg, username.trim());
      return { ok: true, userFound: found.length === 1, ambiguous: found.length > 1 };
    });
  } catch (e) { return { ok: false, code: e.code === 'INVALID_CREDENTIALS' ? 'bind_failed' : (e.code ?? 'UNAVAILABLE') }; } finally { await close(svc); }
}
