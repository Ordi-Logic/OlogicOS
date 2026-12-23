import { randomUUID } from 'node:crypto';
import { ExternalAuthError } from './errors.js';
import { ldapAuthenticate, ldapTest, validateLdapConfig, LDAP_PRESETS } from './ldap.js';
import { completeOidc, discover, buildAuthUrl, newPkce, newToken, oidcTest, validateOidcConfig } from './oidc.js';

export const MASK = '********';
export const EXTERNAL_PASSWORD_SENTINEL = '!external'; // jamais un hash argon2 valide : verifyPassword() échoue toujours
const RANK = { viewer: 0, operator: 1, admin: 2 };
const SECRET_FIELD = { ldap: 'bindPassword', oidc: 'clientSecret' };
const TARGET_KEYS = { ldap: ['url', 'bindDn'], oidc: ['issuer', 'clientId'] };

const str = (v, max = 512) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const pick = (src, spec) => Object.fromEntries(Object.entries(spec).map(([k, f]) => [k, f(src?.[k])]).filter(([, v]) => v !== undefined && v !== ''));
const CONFIG_SPEC = {
  ldap: { url: str, startTls: bool, tlsRejectUnauthorized: bool, caCert: (v) => str(v, 20000), bindDn: str, baseDn: str, userFilter: (v) => str(v, 1000), usernameAttr: (v) => str(v, 64), emailAttr: (v) => str(v, 64), nameAttr: (v) => str(v, 64), groupMode: (v) => (['memberOf', 'search', 'none'].includes(v) ? v : undefined), groupAttr: (v) => str(v, 64), groupBaseDn: str, groupFilter: (v) => str(v, 1000), timeoutMs: (v) => (Number.isInteger(v) ? v : undefined) },
  oidc: { issuer: str, clientId: str, scopes: (v) => str(v, 200), clientAuth: (v) => (['basic', 'post'].includes(v) ? v : undefined), groupsClaim: (v) => str(v, 64), emailClaim: (v) => str(v, 64), nameClaim: (v) => str(v, 64), usernameClaim: (v) => str(v, 64), allowHttp: bool, redirectBase: str },
};

const matches = (pattern, group) => {
  const p = String(pattern).trim().toLowerCase(); const g = String(group).trim().toLowerCase();
  if (!p) return false;
  if (p === g) return true;
  const cn = /^cn=((?:\\.|[^,\\])+)/i.exec(g)?.[1]; // « CN=Admins,OU=… » ↔ « admins »
  return cn !== undefined && cn.replace(/\\(.)/g, '$1') === p;
};

const sanitizeMappings = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 100).map((m) => ({
  match: str(m?.match, 512) ?? '', ...(m?.role in RANK ? { role: m.role } : {}), ...(m?.groupId ? { groupId: String(m.groupId).slice(0, 64) } : {}),
})).filter((m) => m.match && (m.role || m.groupId));

/**
 * Fournisseurs d'identité externes (LDAP/AD, OIDC) : configuration chiffrée + connexion avec création/synchronisation du compte (JIT).
 * Les protocoles sont injectables (`ldap`, `oidc`) pour les tests.
 */
export function createIdentityService({ repo, users, groups, crypto, license, revoke, audit, log, ldap, oidc, fetchFn } = {}) {
  const proto = {
    ldap: { authenticate: ldapAuthenticate, test: ldapTest, ...ldap },
    oidc: { complete: completeOidc, test: oidcTest, discover, ...oidc },
  };
  const licensed = () => (license ? license.hasFeature('external-auth') === true : true);
  const aad = (id, f) => `idp:${id}:${f}`;
  const secretOf = (idp) => { const f = SECRET_FIELD[idp.type]; const p = idp.secrets?.[f]; return p ? crypto.decrypt(p, aad(idp.id, f)) : ''; };
  const view = (idp) => {
    const { secrets, nameKey, ...rest } = idp;
    return { ...rest, secrets: Object.fromEntries(Object.keys(secrets ?? {}).map((k) => [k, MASK])) };
  };

  /** Valide + normalise une saisie admin. Retourne { doc, secret } ou lève ExternalAuthError('bad_request:<code>'). */
  function normalize(type, body, base = {}) {
    const cfg = { ...(base.config ?? {}), ...pick(body.config, CONFIG_SPEC[type]) };
    if (type === 'ldap' && body.config?.preset in LDAP_PRESETS) Object.assign(cfg, Object.fromEntries(Object.entries(LDAP_PRESETS[body.config.preset]).filter(([k]) => cfg[k] === undefined)));
    const bad = type === 'ldap' ? validateLdapConfig(cfg) : validateOidcConfig(cfg);
    if (bad) throw new ExternalAuthError(bad, 400);
    const defaultRole = body.defaultRole ?? base.defaultRole ?? 'viewer';
    if (!['viewer', 'operator'].includes(defaultRole)) throw new ExternalAuthError('defaultRole_invalid', 400);
    return {
      config: cfg,
      defaultRole,
      defaultGroupIds: Array.isArray(body.defaultGroupIds) ? [...new Set(body.defaultGroupIds.map(String))].slice(0, 100) : (base.defaultGroupIds ?? []),
      groupMappings: body.groupMappings !== undefined ? sanitizeMappings(body.groupMappings) : (base.groupMappings ?? []),
      autoCreate: body.autoCreate ?? base.autoCreate ?? true,
      allowAdminMapping: body.allowAdminMapping ?? base.allowAdminMapping ?? false,
      enabled: body.enabled ?? base.enabled ?? true,
    };
  }

  const svc = {
    repo,
    _proto: proto, // exposé pour les tests (substitution du client LDAP / du client HTTP OIDC)
    licensed,
    async list() { return (await repo.list()).map(view); },
    async get(id) { const d = await repo.findById(id); return d ? view(d) : null; },
    /** Écran de connexion : uniquement id/type/nom des fournisseurs actifs, vide hors licence. */
    async listPublic() {
      if (!licensed()) return [];
      return (await repo.list()).filter((p) => p.enabled !== false).map(({ id, type, name }) => ({ id, type, name }));
    },

    async create(body) {
      const type = body.type;
      const fields = normalize(type, body);
      const id = randomUUID();
      const sec = typeof body.secret === 'string' && body.secret && body.secret !== MASK ? body.secret : null;
      if (type === 'ldap' && !sec) throw new ExternalAuthError('secret_required', 400);
      const secrets = sec ? { [SECRET_FIELD[type]]: crypto.encrypt(sec, aad(id, SECRET_FIELD[type])) } : {};
      const doc = await repo.insert({ id, type, name: String(body.name).trim(), ...fields, secrets });
      return view(doc);
    },

    async update(id, body) {
      const cur = await repo.findById(id);
      if (!cur) return null;
      const fields = normalize(cur.type, body, cur);
      const f = SECRET_FIELD[cur.type];
      const secrets = { ...(cur.secrets ?? {}) };
      const provided = typeof body.secret === 'string' && body.secret && body.secret !== MASK;
      const targetChanged = TARGET_KEYS[cur.type].some((k) => fields.config[k] !== cur.config[k]);
      if (provided) secrets[f] = crypto.encrypt(body.secret, aad(id, f));
      else if (targetChanged && secrets[f]) throw new ExternalAuthError('secret_required', 400); // un secret n'est jamais réutilisé vers une autre cible
      const set = { ...fields, secrets };
      if (body.name !== undefined) set.name = String(body.name).trim();
      const next = await repo.update(id, set);
      if (cur.enabled !== false && next.enabled === false) await svc.revokeSessions(id);
      return view(next);
    },

    async remove(id) {
      const cur = await repo.findById(id);
      if (!cur) return false;
      await svc.revokeSessions(id, { deactivate: true });
      return repo.remove(id);
    },

    /** Coupe les sessions des comptes issus du fournisseur (désactivation / suppression) ; `deactivate` suspend aussi les fiches. */
    async revokeSessions(id, { deactivate = false } = {}) {
      const rows = (await users.listBySource?.(id)) ?? [];
      for (const u of rows) {
        if (deactivate) await users.update(u._id, { isActive: false });
        await revoke?.(u._id);
      }
    },

    async test(id, body = {}) {
      const cur = id ? await repo.findById(id) : null;
      if (id && !cur) return null;
      const type = cur?.type ?? body.type;
      let fields;
      try { fields = normalize(type, body, cur ?? {}); } catch (e) { return { ok: false, code: e.code }; }
      const secret = body.secret && body.secret !== MASK ? body.secret : cur ? secretOf(cur) : '';
      if (type === 'ldap') return proto.ldap.test({ ...fields.config, bindPassword: secret }, { username: str(body.testUsername, 256) });
      return proto.oidc.test(fields.config, { fetchFn });
    },

    // ───── Connexion ─────
    async load_(id, type) {
      if (!licensed()) throw new ExternalAuthError('LICENSE_FEATURE_REQUIRED', 402);
      const idp = await repo.findById(id);
      if (!idp || idp.enabled === false || idp.type !== type) throw new ExternalAuthError('INVALID_CREDENTIALS');
      return idp;
    },

    async ldapLogin(id, username, password) {
      const idp = await svc.load_(id, 'ldap');
      const profile = await proto.ldap.authenticate({ ...idp.config, bindPassword: secretOf(idp) }, { username, password });
      return { idp, user: await svc.provision(idp, profile) };
    },

    async oidcStart(id, { redirectUri, forceLogin = false }) {
      const idp = await svc.load_(id, 'oidc');
      const meta = await proto.oidc.discover(idp.config, { fetchFn });
      const pkce = newPkce(); const state = newToken(); const nonce = newToken();
      return { url: buildAuthUrl(idp.config, meta, { redirectUri, state, nonce, challenge: pkce.challenge, forceLogin }), state, nonce, verifier: pkce.verifier };
    },

    async oidcFinish(id, { code, redirectUri, verifier, nonce }, opts = {}) {
      const idp = await svc.load_(id, 'oidc');
      const profile = await proto.oidc.complete(idp.config, secretOf(idp), { code, redirectUri, verifier, nonce }, { fetchFn, ...opts });
      return { idp, user: await svc.provision(idp, profile) };
    },

    /** Rôle et groupes OlogicOS déduits des groupes externes (admin seulement si `allowAdminMapping`). */
    computeAccess(idp, externalGroups) {
      let role = idp.defaultRole ?? 'viewer';
      const gids = new Set(idp.defaultGroupIds ?? []);
      for (const m of idp.groupMappings ?? []) {
        if (!externalGroups.some((g) => matches(m.match, g))) continue;
        if (m.groupId) gids.add(m.groupId);
        if (m.role && (m.role !== 'admin' || idp.allowAdminMapping === true) && RANK[m.role] > RANK[role]) role = m.role;
      }
      return { role, groupIds: [...gids] };
    },

    /** Crée (JIT) ou synchronise la fiche locale. Jamais de liaison automatique à un compte local existant (anti-détournement par courriel). */
    async provision(idp, profile) {
      const known = new Set(((await groups?.list?.()) ?? []).map((g) => g.id));
      const access = svc.computeAccess(idp, profile.groups ?? []);
      const groupIds = access.groupIds.filter((g) => known.has(g));
      const email = (profile.email || `${String(profile.externalId).replace(/[^a-z0-9._-]/gi, '_').slice(0, 60)}@${idp.id}.external.invalid`).toLowerCase();
      const displayName = (profile.displayName || profile.username || email.split('@')[0]).slice(0, 80);

      let user = await users.findByExternal(idp.id, profile.externalId);
      if (!user) {
        if (idp.autoCreate === false) throw new ExternalAuthError('NOT_PROVISIONED', 403);
        const clash = await users.findByEmail(email);
        if (clash) {
          // Même identité renommée côté annuaire (même fournisseur) → rattachement ; compte local ou d'un autre fournisseur → refus.
          if (clash.authSource !== idp.id) throw new ExternalAuthError('ACCOUNT_CONFLICT', 409);
          user = await users.update(clash._id, { externalId: String(profile.externalId) });
        } else {
          const role = access.role;
          try {
            user = await users.create({ email, passwordHash: EXTERNAL_PASSWORD_SENTINEL, role, displayName, allowedModules: [], groupIds, authSource: idp.id, externalId: profile.externalId });
          } catch (e) { if (e?.code === 11000) throw new ExternalAuthError('ACCOUNT_CONFLICT', 409); throw e; }
          audit?.('auth.external.provisioned', { actor: user, meta: { provider: idp.name, role } });
          return user;
        }
      }
      if (user.isActive === false || user.serviceOnly === true) throw new ExternalAuthError('INVALID_CREDENTIALS');
      let role = access.role;
      // Garde-fou : ne jamais rétrograder le dernier administrateur actif.
      if (user.role === 'admin' && role !== 'admin' && (await users.countActiveAdmins?.()) <= 1) role = 'admin';
      const set = {};
      if (role !== user.role) set.role = role;
      if (JSON.stringify([...groupIds].sort()) !== JSON.stringify([...(user.groupIds ?? [])].sort())) set.groupIds = groupIds;
      if (profile.displayName && profile.displayName !== user.displayName) set.displayName = displayName;
      if (Object.keys(set).length) user = (await users.update(user._id, set)) ?? { ...user, ...set };
      return user;
    },
  };
  return svc;
}
