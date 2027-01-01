// Licence active : document `_id: 'license'` de `system_settings` ({ key, activatedAt, activatedBy, lastSeenAt }).
// Séparé du document `global` (patch utilisateur) et de `setup`. La clé est signée (non secrète) mais jamais renvoyée en entier par l'API.
export function createLicenseRepo(db) {
  const col = db.collection('system_settings');
  return {
    get: () => col.findOne({ _id: 'license' }),
    // `rev` est exigé par le validateur de `system_settings` (config/db-init.js) : sans lui, MongoDB refuse l'écriture (erreur 121).
    save: async (doc) => { await col.replaceOne({ _id: 'license' }, { _id: 'license', ...doc, rev: 1 }, { upsert: true }); },
    /** Avance la date observée sans toucher au reste : ne réécrit jamais une clé remplacée entre-temps, ne recrée pas une licence retirée. */
    touch: async (lastSeenAt) => { await col.updateOne({ _id: 'license' }, { $max: { lastSeenAt } }); },
    clear: async () => { await col.deleteOne({ _id: 'license' }); },
  };
}

export function createMemoryLicenseRepo() {
  let doc = null;
  return {
    get: async () => (doc ? structuredClone(doc) : null),
    save: async (d) => { doc = { _id: 'license', ...structuredClone(d) }; },
    touch: async (lastSeenAt) => { if (doc) doc.lastSeenAt = Math.max(Number(doc.lastSeenAt) || 0, lastSeenAt); },
    clear: async () => { doc = null; },
  };
}
