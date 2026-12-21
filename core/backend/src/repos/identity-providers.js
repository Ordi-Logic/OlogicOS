import { randomUUID } from 'node:crypto';

// Fournisseurs d'identité externes (collection `identity_providers`). `id` = UUID applicatif ; `nameKey` = nom en minuscules (unicité).
// `secrets` : champs chiffrés { v, iv, tag, ct } (AAD `idp:<id>:<champ>`), jamais exposés.
const view = ({ _id, ...rest }) => rest;
const norm = (s) => String(s).trim().toLowerCase();
const dupErr = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });

export function createIdentityProvidersRepo(db) {
  const col = db.collection('identity_providers');
  return {
    async list() { return (await col.find({}).sort({ nameKey: 1 }).toArray()).map(view); },
    async findById(id) { const d = await col.findOne({ id: String(id) }); return d ? view(d) : null; },
    async insert(doc) {
      const full = { id: randomUUID(), nameKey: norm(doc.name), createdAt: new Date(), ...doc };
      await col.insertOne(full);
      return view(full);
    },
    async update(id, set) {
      const s = { ...set };
      if (s.name !== undefined) s.nameKey = norm(s.name);
      const d = await col.findOneAndUpdate({ id: String(id) }, { $set: s }, { returnDocument: 'after' });
      return d ? view(d) : null;
    },
    async remove(id) { return (await col.deleteOne({ id: String(id) })).deletedCount > 0; },
    async replaceSecret(id, field, expected, next) {
      return (await col.updateOne({ id: String(id), [`secrets.${field}.ct`]: expected.ct }, { $set: { [`secrets.${field}`]: next } })).modifiedCount === 1;
    },
  };
}

export function createMemoryIdentityProvidersRepo() {
  const rows = [];
  const find = (id) => rows.find((r) => r.id === String(id));
  return {
    async list() { return rows.map((r) => structuredClone(r)).sort((a, b) => a.nameKey.localeCompare(b.nameKey)); },
    async findById(id) { const r = find(id); return r ? structuredClone(r) : null; },
    async insert(doc) {
      if (rows.some((r) => r.nameKey === norm(doc.name))) throw dupErr();
      const full = { id: randomUUID(), nameKey: norm(doc.name), createdAt: new Date(), ...structuredClone(doc) };
      rows.push(full);
      return structuredClone(full);
    },
    async update(id, set) {
      const r = find(id); if (!r) return null;
      if (set.name !== undefined) { if (rows.some((x) => x.nameKey === norm(set.name) && x.id !== r.id)) throw dupErr(); r.nameKey = norm(set.name); }
      Object.assign(r, structuredClone(set));
      return structuredClone(r);
    },
    async remove(id) { const i = rows.findIndex((r) => r.id === String(id)); if (i < 0) return false; rows.splice(i, 1); return true; },
    async replaceSecret(id, field, expected, next) { const r = find(id); if (!r || r.secrets?.[field]?.ct !== expected.ct) return false; r.secrets[field] = next; return true; },
  };
}
