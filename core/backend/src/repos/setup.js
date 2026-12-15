// État de l'assistant de premier démarrage : document `_id: 'setup'` de la collection `system_settings`
// ({ setupCompleted, completedAt, lock, lockedAt }). Séparé du document `global` (réécrit en entier par le dépôt de réglages).
const LOCK_TTL_MS = 2 * 60_000;

export function createSetupRepo(db) {
  const col = db.collection('system_settings');
  return {
    get: () => col.findOne({ _id: 'setup' }),
    /** Verrou atomique (un seul `complete` à la fois ; verrou périmé repris après 2 min). Retourne false si déjà pris/terminé. */
    async acquireLock() {
      const cutoff = new Date(Date.now() - LOCK_TTL_MS);
      try {
        const r = await col.updateOne(
          { _id: 'setup', setupCompleted: { $ne: true }, $or: [{ lock: { $ne: true } }, { lockedAt: { $lt: cutoff } }] },
          { $set: { lock: true, lockedAt: new Date(), rev: 1 } }, { upsert: true });
        return r.matchedCount + r.upsertedCount > 0;
      } catch (e) { if (e.code === 11000) return false; throw e; }
    },
    releaseLock: () => col.updateOne({ _id: 'setup' }, { $set: { lock: false } }),
    markCompleted: () => col.updateOne({ _id: 'setup' }, { $set: { setupCompleted: true, completedAt: new Date(), lock: false, rev: 1 } }, { upsert: true }),
  };
}

export function createMemorySetupRepo() {
  let doc = null;
  return {
    get: async () => (doc ? { ...doc } : null),
    async acquireLock() {
      if (doc?.setupCompleted || (doc?.lock && Date.now() - doc.lockedAt < LOCK_TTL_MS)) return false;
      doc = { ...(doc ?? {}), _id: 'setup', lock: true, lockedAt: Date.now() }; return true;
    },
    releaseLock: async () => { if (doc) doc.lock = false; },
    markCompleted: async () => { doc = { ...(doc ?? {}), _id: 'setup', setupCompleted: true, completedAt: new Date(), lock: false }; },
  };
}
