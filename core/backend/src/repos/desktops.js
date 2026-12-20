import { ObjectId } from 'mongodb';

const oid = (id) => { try { return ObjectId.createFromHexString(String(id)); } catch { return null; } };

/**
 * Bureaux virtuels (collection `user_desktops`, un document par bureau).
 * Toutes les opérations sont bornées par `userId` : un utilisateur n'accède jamais au bureau d'un autre.
 * `update` est un compare-and-set sur `rev` (null si le bureau n'existe pas OU si `rev` est périmé).
 */
export function createDesktopsRepo(db) {
  const col = db.collection('user_desktops');
  return {
    list: (userId) => col.find({ userId: String(userId) }).sort({ order: 1, _id: 1 }).toArray(),
    count: (userId) => col.countDocuments({ userId: String(userId) }),
    /** Bureaux partagés des AUTRES utilisateurs (lecture seule côté appelant). */
    listShared: (userId) => col.find({ visibility: 'shared', userId: { $ne: String(userId) } }).sort({ userId: 1, order: 1 }).toArray(),
    async findShared(id) {
      const _id = oid(id);
      return _id ? col.findOne({ _id, visibility: 'shared' }) : null;
    },
    async insert(doc) {
      const { insertedId } = await col.insertOne({ ...doc });
      return { ...doc, _id: insertedId };
    },
    async findOne(id, userId) {
      const _id = oid(id);
      return _id ? col.findOne({ _id, userId: String(userId) }) : null;
    },
    async update(id, userId, rev, set) {
      const _id = oid(id);
      if (!_id) return null;
      return col.findOneAndUpdate({ _id, userId: String(userId), rev }, { $set: set, $inc: { rev: 1 } }, { returnDocument: 'after' });
    },
    async remove(id, userId) {
      const _id = oid(id);
      if (!_id) return false;
      return (await col.deleteOne({ _id, userId: String(userId) })).deletedCount === 1;
    },
    /** Supprime tous les bureaux d'un utilisateur (suppression du compte). */
    removeAllForUser: async (userId) => (await col.deleteMany({ userId: String(userId) })).deletedCount,
    async setOrders(userId, ids) {
      const ops = ids.map((id, order) => ({ updateOne: { filter: { _id: oid(id), userId: String(userId) }, update: { $set: { order } } } }));
      if (ops.length) await col.bulkWrite(ops, { ordered: true });
    },
  };
}

/** Même interface en mémoire (tests, E2E). Émule l'index unique partiel (userId) pour `seed: true`. */
export function createMemoryDesktopsRepo() {
  const docs = [];
  let n = 0;
  const mine = (userId) => docs.filter((d) => d.userId === String(userId));
  return {
    list: async (userId) => mine(userId).sort((a, b) => a.order - b.order).map((d) => structuredClone(d)),
    count: async (userId) => mine(userId).length,
    listShared: async (userId) => docs.filter((d) => d.visibility === 'shared' && d.userId !== String(userId)).map((d) => structuredClone(d)),
    findShared: async (id) => { const d = docs.find((x) => x._id === id && x.visibility === 'shared'); return d ? structuredClone(d) : null; },
    async insert(doc) {
      if (doc.seed && mine(doc.userId).some((d) => d.seed)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      const d = structuredClone({ ...doc, userId: String(doc.userId), _id: `d${++n}` });
      docs.push(d);
      return structuredClone(d);
    },
    findOne: async (id, userId) => { const d = mine(userId).find((x) => x._id === id); return d ? structuredClone(d) : null; },
    async update(id, userId, rev, set) {
      const d = mine(userId).find((x) => x._id === id && x.rev === rev);
      if (!d) return null;
      Object.assign(d, structuredClone(set), { rev: d.rev + 1 });
      return structuredClone(d);
    },
    async remove(id, userId) {
      const i = docs.findIndex((x) => x._id === id && x.userId === String(userId));
      if (i < 0) return false;
      docs.splice(i, 1);
      return true;
    },
    async removeAllForUser(userId) { const n = mine(userId).length; for (let i = docs.length - 1; i >= 0; i--) if (docs[i].userId === String(userId)) docs.splice(i, 1); return n; },
    async setOrders(userId, ids) { ids.forEach((id, order) => { const d = mine(userId).find((x) => x._id === id); if (d) d.order = order; }); },
  };
}
