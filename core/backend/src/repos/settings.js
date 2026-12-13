// Paramètres système : un document unique `_id: 'global'` { rev, values, secrets, updatedAt, updatedBy }.
export function createSettingsRepo(db) {
  const col = db.collection('system_settings');
  return {
    get: () => col.findOne({ _id: 'global' }),
    /** Écriture optimiste : échoue (false) si `rev` a changé entre-temps (deux admins en parallèle). */
    async save(doc, expectedRev) {
      const next = { ...doc, rev: expectedRev + 1, updatedAt: new Date() };
      if (expectedRev === 0) {
        try { await col.insertOne({ _id: 'global', ...next }); return next; } catch (e) { if (e.code === 11000) return null; throw e; }
      }
      const r = await col.replaceOne({ _id: 'global', rev: expectedRev }, { _id: 'global', ...next });
      return r.matchedCount ? next : null;
    },
  };
}
