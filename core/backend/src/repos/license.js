// Licence active : document `_id: 'license'` de `system_settings` ({ key, activatedAt, activatedBy, lastSeenAt }).
// Séparé du document `global` (patch utilisateur) et de `setup`. La clé est signée (non secrète) mais jamais renvoyée en entier par l'API.
export function createLicenseRepo(db) {
  const col = db.collection('system_settings');
  return {
    get: () => col.findOne({ _id: 'license' }),
    // `rev` est exigé par le validateur de `system_settings` (config/db-init.js) : sans lui, MongoDB refuse l'écriture (erreur 121).
    save: async (doc) => { await col.replaceOne({ _id: 'license' }, { _id: 'license', ...doc, rev: 1 }, { upsert: true }); },
    clear: async () => { await col.deleteOne({ _id: 'license' }); },
  };
}

export function createMemoryLicenseRepo() {
  let doc = null;
  return {
    get: async () => (doc ? structuredClone(doc) : null),
    save: async (d) => { doc = { _id: 'license', ...structuredClone(d) }; },
    clear: async () => { doc = null; },
  };
}
