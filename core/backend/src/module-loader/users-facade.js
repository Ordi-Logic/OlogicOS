import { verifyPassword, dummyVerify } from '../auth/password.js';

/**
 * Opérations « comptes » exposées aux modules (permissions `users:resolve`, `users:verify`, `users:credential`).
 * Une seule implémentation, utilisée par le chargeur (maître) et par la passerelle de services (satellites, `satellites/service-gateway.js`).
 * Aucune opération ne renvoie de hash de mot de passe ni de secret 2FA.
 */
export function createUsersFacade({ users, crypto }) {
  const aad = (id) => `user:${String(id)}:smb`;
  return {
    /** Droits courants d'un compte (lecture seule). */
    async resolve(id) {
      const u = await users.findById(String(id)).catch(() => null);
      return u ? { id: String(u._id), role: u.role, allowedModules: u.allowedModules ?? '*', isActive: u.isActive !== false, tokenVersion: u.tokenVersion ?? 0, email: u.email ?? null, username: u.username ?? null, displayName: u.displayName ?? null } : null;
    },
    /** Mot de passe du portail : compte inactif, inconnu, sans mot de passe ou avec 2FA = refus (temps égalisé). */
    async verifyPassword(id, password) {
      const pw = typeof password === 'string' && password.length > 0 && password.length <= 512 ? password : null;
      const u = pw ? await users.findById(String(id)).catch(() => null) : null;
      if (!u || !u.passwordHash || u.isActive === false || u.twoFactor?.enabled === true) { await dummyVerify(pw ?? 'x'); return { ok: false }; }
      return { ok: await verifyPassword(u.passwordHash, pw) };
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
