import { randomUUID } from 'node:crypto';

// Fournisseur SSO : applications (`idp_clients`), clé de signature (`idp_keys`) et jetons éphémères (`idp_grants`).
// Un grant n'est jamais stocké en clair : `hash` = SHA-256 du jeton. `claim` le marque utilisé de façon atomique, ce qui
// permet de distinguer un jeton inconnu d'un jeton rejoué.
const view = ({ _id, ...rest }) => rest;

export function createIdpRepo(db) {
  const clients = db.collection('idp_clients');
  const keys = db.collection('idp_keys');
  const grants = db.collection('idp_grants');
  return {
    clients: {
      async list() { return (await clients.find({}).sort({ name: 1 }).toArray()).map(view); },
      async findById(id) { const d = await clients.findOne({ id: String(id) }); return d ? view(d) : null; },
      async insert(doc) { const full = { id: randomUUID(), createdAt: new Date(), ...doc }; await clients.insertOne(full); return view(full); },
      async update(id, set) { const d = await clients.findOneAndUpdate({ id: String(id) }, { $set: set }, { returnDocument: 'after' }); return d ? view(d) : null; },
      async remove(id) { return (await clients.deleteOne({ id: String(id) })).deletedCount > 0; },
    },
    keys: {
      async active() { const d = await keys.findOne({ slot: 'active' }); return d ? view(d) : null; },
      /** Insère la clé active ; si un autre processus l'a créée entre-temps (index unique), retourne la sienne. */
      async insertActive(doc) {
        try { await keys.insertOne({ ...doc, slot: 'active' }); } catch (e) { if (e.code !== 11000) throw e; }
        return this.active();
      },
      async replacePrivateKey(kid, expected, next) { return (await keys.updateOne({ kid, 'privateKey.ct': expected.ct }, { $set: { privateKey: next } })).modifiedCount === 1; },
    },
    grants: {
      insert: (doc) => grants.insertOne({ ...doc }),
      async find(kind, hash) { const d = await grants.findOne({ kind, hash, expiresAt: { $gt: new Date() } }); return d ? view(d) : null; },
      /** `{ grant, reused }` : le premier appel consomme ; les suivants voient `reused: true`. `null` si inconnu ou expiré. */
      async claim(kind, hash) {
        const d = await grants.findOneAndUpdate({ kind, hash, used: { $ne: true }, expiresAt: { $gt: new Date() } }, { $set: { used: true } });
        const doc = d?.value ?? d;
        if (doc) return { grant: view(doc), reused: false };
        const old = await this.find(kind, hash);
        return old ? { grant: old, reused: true } : null;
      },
      remove: (kind, hash) => grants.deleteOne({ kind, hash }),
      removeFamily: (family) => grants.deleteMany({ family }),
      removeByClient: (clientId) => grants.deleteMany({ clientId: String(clientId) }),
    },
  };
}

export function createMemoryIdpRepo() {
  const clients = []; let key = null; let grants = [];
  const clone = (x) => (x ? structuredClone(x) : null);
  const find = (kind, hash) => grants.find((g) => g.kind === kind && g.hash === hash && g.expiresAt > new Date());
  return {
    clients: {
      list: async () => clients.map(clone).sort((a, b) => a.name.localeCompare(b.name)),
      findById: async (id) => clone(clients.find((c) => c.id === String(id))),
      insert: async (doc) => { const full = { id: randomUUID(), createdAt: new Date(), ...structuredClone(doc) }; clients.push(full); return clone(full); },
      update: async (id, set) => { const c = clients.find((x) => x.id === String(id)); if (!c) return null; Object.assign(c, structuredClone(set)); return clone(c); },
      remove: async (id) => { const i = clients.findIndex((x) => x.id === String(id)); if (i < 0) return false; clients.splice(i, 1); return true; },
    },
    keys: {
      active: async () => clone(key),
      insertActive: async (doc) => { key ??= { ...structuredClone(doc), slot: 'active' }; return clone(key); },
      replacePrivateKey: async (kid, expected, next) => { if (key?.kid !== kid || key.privateKey.ct !== expected.ct) return false; key.privateKey = next; return true; },
    },
    grants: {
      insert: async (doc) => { grants.push(structuredClone(doc)); },
      find: async (kind, hash) => clone(find(kind, hash)),
      claim: async (kind, hash) => { const g = find(kind, hash); if (!g) return null; const reused = g.used === true; g.used = true; return { grant: clone(g), reused }; },
      remove: async (kind, hash) => { grants = grants.filter((g) => !(g.kind === kind && g.hash === hash)); },
      removeFamily: async (family) => { grants = grants.filter((g) => g.family !== family); },
      removeByClient: async (id) => { grants = grants.filter((g) => g.clientId !== String(id)); },
      _all: () => grants,
    },
  };
}
