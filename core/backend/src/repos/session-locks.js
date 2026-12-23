// Verrous de session (kiosque / écran verrouillé), indexés par l'identifiant stable de session (`sid`).
// Une ligne n'est supprimée que par un déverrouillage réussi : la déconnexion la laisse expirer, pour que
// les jetons d'accès déjà émis de la même session restent bloqués.
const strip = (r) => { if (!r) return null; const { _id, ...rest } = r; return rest; };

export function createSessionLocksRepo(db) {
  const col = db.collection('session_locks');
  return {
    get: async (sid) => strip(await col.findOne({ sid })),
    set: (sid, userId, mode, expiresAt) => col.updateOne({ sid }, { $set: { userId: String(userId), mode, expiresAt }, $setOnInsert: { failures: 0, lockedAt: new Date() } }, { upsert: true }),
    touch: (sid, expiresAt) => col.updateOne({ sid }, { $set: { expiresAt } }),
    /** Ajoute `delta` au compteur d'échecs (atomique) et retourne la nouvelle valeur. */
    async addFailure(sid, delta = 1) {
      const r = await col.findOneAndUpdate({ sid }, { $inc: { failures: delta } }, { returnDocument: 'after' });
      return (r?.value ?? r)?.failures ?? 0;
    },
    remove: (sid) => col.deleteOne({ sid }),
  };
}

export function createMemorySessionLocksRepo() {
  const rows = new Map();
  return {
    get: async (sid) => (rows.has(sid) ? { ...rows.get(sid) } : null),
    set: async (sid, userId, mode, expiresAt) => { rows.set(sid, { failures: 0, lockedAt: new Date(), ...rows.get(sid), sid, userId: String(userId), mode, expiresAt }); },
    touch: async (sid, expiresAt) => { const r = rows.get(sid); if (r) r.expiresAt = expiresAt; },
    addFailure: async (sid, delta = 1) => { const r = rows.get(sid); if (!r) return 0; r.failures += delta; return r.failures; },
    remove: async (sid) => { rows.delete(sid); },
  };
}
