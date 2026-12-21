import { createHash, randomBytes } from 'node:crypto';

/**
 * Identification par compte du portail (SSO « redirection ») pour les modules qui exposent un service à des visiteurs
 * (permission `sso:portal`, `ctx.sso`). Le mot de passe (et le 2FA) n'est jamais saisi sur le service du module : le visiteur est
 * renvoyé vers le portail, s'y connecte normalement, puis revient avec un **ticket à usage unique** (60 s, lié au module, à
 * l'instance et à l'état de la demande). Le module échange le ticket contre l'identité du compte ; il décide lui-même qui est admis.
 */
const TICKET_TTL_MS = 60_000;
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const err = (code) => Object.assign(new Error(code), { code });

export function createSsoService({ db, users, groupResolver = null, now = () => Date.now() }) {
  const providers = new Map(); // moduleId → { callback(instanceId, state) → { url } | null }
  const col = db.collection('sso_tickets');
  col.createIndex?.({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch?.(() => {});

  /** Ticket pour l'utilisateur authentifié `user` (le jeton d'accès du portail a déjà été vérifié par le cœur). */
  async function issue({ user, moduleId, instanceId, state }) {
    const provider = providers.get(moduleId);
    if (!provider) throw err('SSO_UNAVAILABLE');
    let target;
    try { target = await provider.callback(String(instanceId), String(state)); } catch { target = null; }
    let url;
    try { url = new URL(target?.url); } catch { throw err('SSO_UNAVAILABLE'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw err('SSO_UNAVAILABLE');
    const code = randomBytes(32).toString('base64url');
    await col.insertOne({ hash: sha(code), userId: String(user.id ?? user._id), moduleId, instanceId: String(instanceId), stateHash: sha(state), expiresAt: new Date(now() + TICKET_TTL_MS) });
    url.searchParams.set('code', code); url.searchParams.set('state', String(state));
    return { redirect: url.toString() };
  }

  /** Échange (une seule fois) : le ticket doit correspondre au module, à l'instance et à l'état. Retourne l'identité ou `null`. */
  async function redeem(moduleId, { code, instanceId, state }) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(code)) return null;
    const hash = sha(code);
    const doc = await col.findOne({ hash });
    if (!doc) return null;
    const gone = await col.deleteOne({ hash }); // usage unique, même en cas de requêtes parallèles
    if (gone?.deletedCount === 0) return null;
    if (new Date(doc.expiresAt).getTime() < now() || doc.moduleId !== moduleId || doc.instanceId !== String(instanceId) || doc.stateHash !== sha(state)) return null;
    return resolve(doc.userId);
  }

  async function resolve(userId) {
    const u = await users.findById(String(userId));
    if (!u || u.isActive === false) return null; // un compte de service est admis : le SSO ne donne aucun accès à la console
    return { id: String(u._id), email: u.email ?? null, displayName: u.displayName ?? null, role: u.role, groupIds: u.groupIds ?? [], allowedModules: groupResolver ? await groupResolver.allowedModules(u) : (u.allowedModules ?? '*') };
  }

  return {
    issue,
    /** Vue limitée au module appelant : enregistrement du fournisseur, échange de ticket, état courant d'un compte. */
    forModule(moduleId) {
      return {
        register(provider) { if (typeof provider?.callback !== 'function') throw new Error('sso.register : { callback } requis'); providers.set(moduleId, provider); },
        redeem: (args) => redeem(moduleId, args ?? {}),
        resolve: (userId) => resolve(userId),
      };
    },
    unregister: (moduleId) => providers.delete(moduleId),
  };
}
