/** État persistant du module (`system_update_state`) + verrou anti-concurrence ; repli en mémoire sans base. */
export function createState({ db } = {}) {
  const col = db?.collection('system_update_state') ?? null;
  const mem = new Map();
  let localLock = false;
  return {
    async get(key) { if (!col) return mem.get(key) ?? null; return (await col.findOne({ _id: key }))?.value ?? null; },
    async set(key, value) { if (!col) { mem.set(key, value); return; } await col.replaceOne({ _id: key }, { _id: key, value, updatedAt: new Date() }, { upsert: true }); },
    /** Verrou exclusif avec expiration (survit à un crash : le TTL le libère). Retourne true si obtenu. */
    async acquireLock(ttlMs = 30 * 60_000) {
      if (localLock) return false;
      if (!col) { localLock = true; return true; }
      const now = new Date();
      try {
        const r = await col.findOneAndUpdate(
          { _id: 'lock', $or: [{ expiresAt: { $lte: now } }, { expiresAt: { $exists: false } }] },
          { $set: { expiresAt: new Date(now.getTime() + ttlMs), at: now } },
          { upsert: true },
        );
        void r; localLock = true; return true;
      } catch (e) { if (e.code === 11000) return false; throw e; } // verrou détenu et non expiré → doublon d'_id
    },
    async releaseLock() { localLock = false; await col?.deleteOne({ _id: 'lock' }); },
  };
}
