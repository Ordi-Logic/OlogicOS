import { verifyPassword, dummyVerify } from '../auth/password.js';

/**
 * Opérations « comptes » exposées aux modules (permissions `users:resolve`, `users:verify`, `users:credential`).
 * Une seule implémentation, utilisée par le chargeur (maître) et par la passerelle de services (satellites, `satellites/service-gateway.js`).
 * Aucune opération ne renvoie de hash de mot de passe ni de secret 2FA.
 */
export function createUsersFacade({ users, crypto, groups = null, groupResolver = null }) {
  const aad = (id) => `user:${String(id)}:smb`;
  return {
    /** Droits courants d'un compte (lecture seule). */
    async resolve(id) {
      const u = await users.findById(String(id)).catch(() => null);
      if (!u) return null;
      const allowedModules = groupResolver ? await groupResolver.allowedModules(u) : (u.allowedModules ?? '*');
      return { id: String(u._id), role: u.role, allowedModules, isActive: u.isActive !== false, serviceOnly: u.serviceOnly === true, twoFactorEnabled: u.twoFactor?.enabled === true, groupIds: u.groupIds ?? [], tokenVersion: u.tokenVersion ?? 0, email: u.email ?? null, sshPublicKeys: Array.isArray(u.sshPublicKeys) ? u.sshPublicKeys : [], username: u.username ?? null, displayName: u.displayName ?? null };
    },
    /** Groupe d'utilisateurs → `{ id, name, memberIds }` (comptes ACTIFS seulement) ou null. Les comptes de service en font partie (ils servent aux protocoles). */
    async resolveGroup(groupId) {
      const gid = String(groupId ?? '');
      const g = gid && groups ? await groups.findById(gid).catch(() => null) : null;
      if (!g) return null;
      const all = await users.list();
      return { id: g.id, name: g.name, memberIds: all.filter((u) => u.isActive !== false && (u.groupIds ?? []).includes(g.id)).map((u) => String(u._id)) };
    },
    /**
     * Mot de passe du portail → `{ ok, reason? }` (temps égalisé). Refus : compte inconnu, inactif, sans mot de passe, ou avec 2FA.
     * `reason` (`INVALID`, `UNKNOWN`, `INACTIVE`, `NO_PASSWORD`, `TWO_FACTOR`, `BAD_PASSWORD`) sert au journal d'administration du module appelant,
     * jamais à la réponse faite au client final. `allowTwoFactor: true` (choix explicite de l'administrateur du module, pour un protocole qui ne
     * peut pas porter de second facteur, ex. FTP) accepte un compte 2FA sur le seul mot de passe.
     */
    async verifyPassword(id, password, { allowTwoFactor = false } = {}) {
      const pw = typeof password === 'string' && password.length > 0 && password.length <= 512 ? password : null;
      const u = pw ? await users.findById(String(id)).catch(() => null) : null;
      const reason = !pw ? 'INVALID' : !u ? 'UNKNOWN' : u.isActive === false ? 'INACTIVE' : !u.passwordHash ? 'NO_PASSWORD' : (u.twoFactor?.enabled === true && allowTwoFactor !== true) ? 'TWO_FACTOR' : null;
      if (reason) { await dummyVerify(pw ?? 'x'); return { ok: false, reason }; }
      return await verifyPassword(u.passwordHash, pw) ? { ok: true } : { ok: false, reason: 'BAD_PASSWORD' };
    },
    /** Hash NT (NTLM) chiffré dans la fiche (AAD `user:<id>:smb`). */
    async setNtHash(id, hex) {
      if (!/^[0-9a-f]{32}$/.test(String(hex))) throw Object.assign(new Error('Hash invalide'), { statusCode: 400 });
      const u = await users.findById(String(id));
      if (!u) throw Object.assign(new Error('Utilisateur introuvable'), { statusCode: 404 });
      await users.update(u._id, { ntHash: crypto.encrypt(hex, aad(u._id)), ntHashAt: new Date() });
    },
    async clearNtHash(id) { const u = await users.findById(String(id)); if (u) await users.unset(u._id, ['ntHash', 'ntHashAt']); },
    async getNtHash(id) {
      const u = await users.findById(String(id));
      if (!u?.ntHash) return null;
      try { return crypto.decrypt(u.ntHash, aad(u._id)); } catch { return null; }
    },
  };
}
