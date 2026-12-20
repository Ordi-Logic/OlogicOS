import { ObjectId } from 'mongodb';

const toId = (id) => (id instanceof ObjectId ? id : ObjectId.createFromHexString(String(id)));

export function createInstancesRepo(db) {
  const col = db.collection('module_instances');
  return {
    newId: () => new ObjectId(),
    insert: (doc) => col.insertOne(doc),
    findById: (id) => col.findOne({ _id: toId(id) }),
    findByName: (moduleId, name) => col.findOne({ moduleId, name }),
    list: (filter = {}) => col.find(filter.moduleId ? { moduleId: filter.moduleId } : {}).sort({ moduleId: 1, name: 1 }).toArray(),
    async update(id, { set, unset }) {
      const upd = { $set: set };
      if (Object.keys(unset).length) upd.$unset = unset;
      return col.findOneAndUpdate({ _id: toId(id) }, upd, { returnDocument: 'after' });
    },
    delete: (id) => col.deleteOne({ _id: toId(id) }),
    /** Transfère la propriété (suppression d'un utilisateur). Retourne le nombre d'instances touchées. */
    reassignOwner: async (from, to) => (await col.updateMany({ ownerId: String(from) }, { $set: { ownerId: String(to) } })).modifiedCount,
    /** Remplace un secret seulement s'il n'a pas changé depuis la lecture (compare-and-set sur `ct`). */
    async replaceSecret(id, field, expected, next) {
      const r = await col.updateOne({ _id: toId(id), [`secrets.${field}.ct`]: expected.ct }, { $set: { [`secrets.${field}`]: next } });
      return r.modifiedCount === 1;
    },
    setStatus: (id, status, lastSeenAt) =>
      col.updateOne({ _id: toId(id) }, { $set: { status, ...(lastSeenAt ? { lastSeenAt } : {}) } }),
  };
}

export function createModuleDefinitionsRepo(db) {
  const col = db.collection('module_definitions');
  return {
    // Reconstruite à chaque démarrage depuis le disque.
    async replaceAll(defs) {
      await col.deleteMany({});
      if (defs.length) await col.insertMany(defs);
    },
    list: () => col.find({}).sort({ moduleId: 1 }).toArray(),
  };
}
