import { ObjectId } from 'mongodb';

const toId = (id) => { try { return ObjectId.createFromHexString(String(id)); } catch { return null; } };

/** Dépôt MongoDB des satellites (collection `system_satellites`). Les jetons ne sont stockés que sous forme de hash. */
export function createSatellitesRepo(db) {
  const col = db.collection('system_satellites');
  return {
    async insert(doc) { const { insertedId } = await col.insertOne(doc); return { ...doc, _id: insertedId }; },
    list: () => col.find({}).sort({ createdAt: 1 }).toArray(),
    async findById(id) { const _id = toId(id); return _id ? col.findOne({ _id }) : null; },
    async update(id, set) {
      const _id = toId(id); if (!_id) return null;
      return col.findOneAndUpdate({ _id }, { $set: set }, { returnDocument: 'after' });
    },
    async remove(id) { const _id = toId(id); return _id ? (await col.deleteOne({ _id })).deletedCount > 0 : false; },
  };
}

export function createMemorySatellitesRepo() {
  const rows = []; let n = 0;
  return {
    insert: async (d) => { if (rows.some((r) => r.name === d.name)) { const e = new Error('dup'); e.code = 11000; throw e; } const r = { _id: `s${++n}`, ...d }; rows.push(r); return { ...r }; },
    list: async () => rows.map((r) => ({ ...r })),
    findById: async (id) => { const r = rows.find((x) => String(x._id) === String(id)); return r ? { ...r } : null; },
    update: async (id, set) => { const r = rows.find((x) => String(x._id) === String(id)); if (!r) return null; Object.assign(r, set); return { ...r }; },
    remove: async (id) => { const i = rows.findIndex((x) => String(x._id) === String(id)); if (i < 0) return false; rows.splice(i, 1); return true; },
    _all: rows,
  };
}
