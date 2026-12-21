import { randomUUID } from 'node:crypto';

// Groupes d'utilisateurs (collection `user_groups`). Identifiant applicatif `id` (UUID) ; l'appartenance est portée par `users.groupIds`.
// `nameKey` = nom en minuscules (unicité insensible à la casse).
const view = ({ _id, ...rest }) => rest;
const norm = (s) => String(s).trim().toLowerCase();

export function createGroupsRepo(db) {
  const col = db.collection('user_groups');
  return {
    async list() { return (await col.find({}).sort({ nameKey: 1 }).toArray()).map(view); },
    async findById(id) { const d = await col.findOne({ id: String(id) }); return d ? view(d) : null; },
    async findByIds(ids) { return (await col.find({ id: { $in: ids.map(String) } }).toArray()).map(view); },
    async create({ name, description = '', allowedModules = [] }) {
      const doc = { id: randomUUID(), name: String(name).trim(), nameKey: norm(name), description, allowedModules, createdAt: new Date() };
      await col.insertOne(doc);
      return view(doc);
    },
    async update(id, set) {
      const s = { ...set };
      if (s.name !== undefined) { s.name = String(s.name).trim(); s.nameKey = norm(s.name); }
      const d = await col.findOneAndUpdate({ id: String(id) }, { $set: s }, { returnDocument: 'after' });
      return d ? view(d) : null;
    },
    async remove(id) { return (await col.deleteOne({ id: String(id) })).deletedCount > 0; },
  };
}

export function createMemoryGroupsRepo() {
  const rows = [];
  const dupName = (key, except) => rows.some((r) => r.nameKey === key && r.id !== except);
  const dupErr = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
  return {
    async list() { return rows.map((r) => ({ ...r })).sort((a, b) => a.nameKey.localeCompare(b.nameKey)); },
    async findById(id) { const r = rows.find((x) => x.id === String(id)); return r ? { ...r } : null; },
    async findByIds(ids) { const s = new Set(ids.map(String)); return rows.filter((r) => s.has(r.id)).map((r) => ({ ...r })); },
    async create({ name, description = '', allowedModules = [] }) {
      if (dupName(norm(name))) throw dupErr();
      const doc = { id: randomUUID(), name: String(name).trim(), nameKey: norm(name), description, allowedModules, createdAt: new Date() };
      rows.push(doc); return { ...doc };
    },
    async update(id, set) {
      const r = rows.find((x) => x.id === String(id)); if (!r) return null;
      if (set.name !== undefined) { if (dupName(norm(set.name), r.id)) throw dupErr(); r.nameKey = norm(set.name); set = { ...set, name: String(set.name).trim() }; }
      Object.assign(r, set); return { ...r };
    },
    async remove(id) { const i = rows.findIndex((x) => x.id === String(id)); if (i < 0) return false; rows.splice(i, 1); return true; },
  };
}
