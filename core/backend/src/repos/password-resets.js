// Jetons de réinitialisation de mot de passe : seul le SHA-256 est stocké ; un jeton actif par compte et par origine (`email`, `admin`).
export function createPasswordResetsRepo(db) {
  const col = db.collection('password_resets');
  const live = (tokenHash) => ({ tokenHash, expiresAt: { $gt: new Date() } });
  return {
    async replaceForUser({ userId, origin, tokenHash, tokenVersion, email, expiresAt }) {
      await col.deleteMany({ userId: String(userId), origin });
      await col.insertOne({ userId: String(userId), origin, tokenHash, tokenVersion, email, expiresAt, createdAt: new Date() });
    },
    findByHash: (tokenHash) => col.findOne(live(tokenHash)),
    /** Consomme atomiquement le jeton (usage unique). */
    consume: (tokenHash) => col.findOneAndDelete(live(tokenHash)),
    async lastIssuedAt(userId, origin) { return (await col.findOne({ userId: String(userId), origin }))?.createdAt ?? null; },
    deleteAllForUser: (userId) => col.deleteMany({ userId: String(userId) }),
  };
}

export function createMemoryPasswordResetsRepo() {
  const rows = [];
  const drop = (keep) => { for (let i = rows.length - 1; i >= 0; i--) if (!keep(rows[i])) rows.splice(i, 1); };
  const indexOf = (tokenHash) => rows.findIndex((r) => r.tokenHash === tokenHash && r.expiresAt > new Date());
  return {
    rows,
    async replaceForUser({ userId, origin, ...row }) {
      drop((r) => !(r.userId === String(userId) && r.origin === origin));
      rows.push({ userId: String(userId), origin, ...row, createdAt: new Date() });
    },
    findByHash: async (tokenHash) => rows[indexOf(tokenHash)] ?? null,
    consume: async (tokenHash) => { const i = indexOf(tokenHash); return i < 0 ? null : rows.splice(i, 1)[0]; },
    lastIssuedAt: async (userId, origin) => rows.find((r) => r.userId === String(userId) && r.origin === origin)?.createdAt ?? null,
    deleteAllForUser: async (userId) => drop((r) => r.userId !== String(userId)),
  };
}
