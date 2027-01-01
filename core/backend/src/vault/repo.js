// Dépôt `system_vault_credentials`. Même interface en mémoire (tests) et sur MongoDB.
export function createVaultRepo(db) {
  const col = db.collection('system_vault_credentials');
  const noId = { projection: { _id: 0 } };
  return {
    insert: async (doc) => { await col.insertOne({ ...doc }); },
    findById: (id) => col.findOne({ id: String(id) }, noId),
    list: () => col.find({}, noId).sort({ label: 1 }).toArray(),
    update: (id, set) => col.findOneAndUpdate({ id: String(id) }, { $set: set }, { ...noId, returnDocument: 'after' }),
    delete: async (id) => (await col.deleteOne({ id: String(id) })).deletedCount > 0,
    reassignOwner: async (from, to) => (await col.updateMany({ ownerId: String(from) }, { $set: { ownerId: String(to) } })).modifiedCount,
    /** Supprime les entrées privées d'un compte (hors `keep` et certificats gérés) et les renvoie. */
    deletePrivateOf: async (ownerId, keep = []) => {
      const filter = { ownerId: String(ownerId), visibility: 'private', managedBy: { $in: [null] }, id: { $nin: [...keep] } };
      const rows = await col.find(filter, noId).toArray();
      if (rows.length) await col.deleteMany({ ...filter, id: { $in: rows.map((r) => r.id) } });
      return rows;
    },
    /** Remplace la DEK enveloppée seulement si elle n'a pas changé depuis la lecture (rotation de clé maître). */
    replaceDek: async (id, expected, next) => (await col.updateOne({ id: String(id), 'encryptedPayload.dek.ct': expected.ct }, { $set: { 'encryptedPayload.dek': next } })).modifiedCount === 1,
  };
}

export function createMemoryVaultRepo() {
  const rows = new Map();
  const get = (id) => (rows.has(String(id)) ? structuredClone(rows.get(String(id))) : null);
  return {
    insert: async (doc) => { rows.set(doc.id, structuredClone(doc)); },
    findById: async (id) => get(id),
    list: async () => [...rows.values()].map((r) => structuredClone(r)).sort((a, b) => a.label.localeCompare(b.label)),
    update: async (id, set) => {
      const r = rows.get(String(id)); if (!r) return null;
      Object.assign(r, structuredClone(set)); return get(id);
    },
    delete: async (id) => rows.delete(String(id)),
    reassignOwner: async (from, to) => { let n = 0; for (const r of rows.values()) if (r.ownerId === String(from)) { r.ownerId = String(to); n++; } return n; },
    deletePrivateOf: async (ownerId, keep = []) => {
      const kept = new Set(keep);
      const out = [...rows.values()].filter((r) => r.ownerId === String(ownerId) && r.visibility === 'private' && !r.managedBy && !kept.has(r.id));
      for (const r of out) rows.delete(r.id);
      return out;
    },
    replaceDek: async (id, expected, next) => {
      const r = rows.get(String(id)); if (!r || r.encryptedPayload.dek.ct !== expected.ct) return false;
      r.encryptedPayload.dek = next; return true;
    },
    _all: rows,
  };
}
