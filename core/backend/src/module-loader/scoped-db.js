import { ObjectId } from 'mongodb';

// Accès Mongo restreint à un module : préfixe de collection imposé, et pour la
// vue par instance, le filtre `instanceId` est forcé sur chaque opération.
const NAME = /^[a-z][a-z0-9_]{0,40}$/;

const TERMINAL = new Set(['toArray', 'next', 'hasNext', 'forEach', 'tryNext']);

/**
 * `buffer` (write-buffer) + `buffered` (noms de collections) : les `insertOne` sur ces collections de métriques sont groupés.
 * Toute lecture/modification de la même collection par le module vide d'abord le tampon (pas de lecture périmée).
 */
export function createScopedDb(db, moduleId, { buffer = null, buffered = new Set() } = {}) {
  const prefix = `mod_${moduleId.replaceAll('-', '_')}_`;
  const raw = (name) => {
    if (!NAME.test(name)) throw new Error(`Nom de collection invalide : ${name}`);
    return db.collection(prefix + name);
  };
  return {
    /** Collection du module (toutes instances). À utiliser avec précaution. */
    collection: raw,
    /** Identifiant Mongo (neuf, ou relu d'une chaîne) : un module n'importe jamais le pilote. */
    objectId: (value) => new ObjectId(value),
    /** Vue limitée à une instance : filtre et champ instanceId imposés. */
    forInstance(instanceId) {
      const iid = String(instanceId);
      const scope = (f = {}) => ({ ...f, instanceId: iid });
      return {
        collection(name) {
          const c = raw(name);
          const buf = buffer && buffered.has(name) ? buffer : null;
          const sync = () => (buf ? buf.flush(c.collectionName) : undefined);
          const wrapCursor = (cur) => {
            const proxy = new Proxy(cur, {
              get(t, p) {
                const v = t[p];
                if (p === Symbol.asyncIterator) return async function* () { await sync(); yield* t; };
                if (typeof v !== 'function') return v;
                if (TERMINAL.has(p)) return async (...a) => { await sync(); return v.apply(t, a); };
                return (...a) => { const r = v.apply(t, a); return r === t ? proxy : r; };
              },
            });
            return proxy;
          };
          return {
            find: (f, o) => (buf ? wrapCursor(c.find(scope(f), o)) : c.find(scope(f), o)),
            findOne: async (f, o) => { await sync(); return c.findOne(scope(f), o); },
            countDocuments: async (f, o) => { await sync(); return c.countDocuments(scope(f), o); },
            insertOne: (doc) => {
              if (!buf) return c.insertOne({ ...doc, instanceId: iid });
              const full = { _id: new ObjectId(), ...doc, instanceId: iid };
              const direct = buf.add(c, full); // undefined = mis en file ; sinon écriture directe (tampon arrêté)
              return direct ?? Promise.resolve({ acknowledged: true, insertedId: full._id });
            },
            insertMany: (docs) => c.insertMany(docs.map((d) => ({ ...d, instanceId: iid }))),
            updateOne: async (f, u, o) => { await sync(); return c.updateOne(scope(f), u, o); },
            updateMany: async (f, u, o) => { await sync(); return c.updateMany(scope(f), u, o); },
            deleteOne: async (f) => { await sync(); return c.deleteOne(scope(f)); },
            deleteMany: async (f) => { await sync(); return c.deleteMany(scope(f)); },
          };
        },
      };
    },
    /** Suppression des données d'une instance (appelée à la suppression de l'instance). */
    async purgeInstance(instanceId) {
      const cols = await db.listCollections({ name: { $regex: `^${prefix}` } }, { nameOnly: true }).toArray();
      for (const { name } of cols) await db.collection(name).deleteMany({ instanceId: String(instanceId) });
    },
  };
}
