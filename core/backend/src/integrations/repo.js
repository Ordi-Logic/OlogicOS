// Dépôt `system_integrations` : un document par IntegrationInstance, `_id` = slug unique (string).
export function createIntegrationsRepo(db) {
  const col = db.collection('system_integrations');
  return {
    ensureIndexes: async () => {
      await col.createIndex({ name: 1 }, { unique: true });
      await col.createIndex({ category: 1, isDefault: 1 });
      // Un seul défaut par catégorie, garanti par la base (course entre deux admins).
      await col.createIndex({ category: 1 }, { unique: true, partialFilterExpression: { isDefault: true }, name: 'one_default_per_category' });
    },
    list: (f = {}) => col.find(f.category ? { category: f.category } : {}).sort({ category: 1, name: 1 }).toArray(),
    findById: (id) => col.findOne({ _id: String(id) }),
    findByName: (name) => col.findOne({ name }),
    insert: (doc) => col.insertOne(doc),
    async update(id, { set = {}, unset = {} }) {
      const upd = { $set: set };
      if (Object.keys(unset).length) upd.$unset = unset;
      return col.findOneAndUpdate({ _id: String(id) }, upd, { returnDocument: 'after' });
    },
    delete: async (id) => (await col.deleteOne({ _id: String(id) })).deletedCount === 1,
    clearDefault: (category, exceptId) => col.updateMany({ category, isDefault: true, _id: { $ne: String(exceptId) } }, { $set: { isDefault: false } }),
    async replaceSecret(id, field, expected, next) {
      return (await col.updateOne({ _id: String(id), [`secrets.${field}.ct`]: expected.ct }, { $set: { [`secrets.${field}`]: next } })).modifiedCount === 1;
    },
  };
}

/** Dépôt en mémoire (tests) : mêmes interfaces. */
export function createMemoryIntegrationsRepo() {
  const docs = [];
  const find = (id) => docs.find((d) => d._id === String(id));
  return {
    ensureIndexes: async () => {},
    list: async (f = {}) => docs.filter((d) => !f.category || d.category === f.category).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)).map((d) => structuredClone(d)),
    findById: async (id) => { const d = find(id); return d ? structuredClone(d) : null; },
    findByName: async (name) => { const d = docs.find((x) => x.name === name); return d ? structuredClone(d) : null; },
    async insert(doc) {
      if (find(doc._id) || docs.some((d) => d.name === doc.name)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      if (doc.isDefault && docs.some((d) => d.category === doc.category && d.isDefault)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      docs.push(structuredClone(doc));
    },
    async update(id, { set = {}, unset = {} }) {
      const d = find(id); if (!d) return null;
      for (const [k, v] of Object.entries(set)) { const [a, b] = k.split('.'); b ? ((d[a] ??= {})[b] = structuredClone(v)) : (d[a] = structuredClone(v)); }
      for (const k of Object.keys(unset)) { const [a, b] = k.split('.'); if (b) delete d[a]?.[b]; else delete d[a]; }
      return structuredClone(d);
    },
    delete: async (id) => { const i = docs.findIndex((d) => d._id === String(id)); if (i < 0) return false; docs.splice(i, 1); return true; },
    async clearDefault(category, exceptId) { for (const d of docs) if (d.category === category && d.isDefault && d._id !== String(exceptId)) d.isDefault = false; },
    async replaceSecret(id, field, expected, next) { const d = find(id); if (!d || d.secrets?.[field]?.ct !== expected.ct) return false; d.secrets[field] = next; return true; },
    _all: docs,
  };
}
