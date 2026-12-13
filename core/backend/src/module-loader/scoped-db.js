// Accès Mongo restreint à un module : préfixe de collection imposé, et pour la
// vue par instance, le filtre `instanceId` est forcé sur chaque opération.
const NAME = /^[a-z][a-z0-9_]{0,40}$/;

export function createScopedDb(db, moduleId) {
  const prefix = `mod_${moduleId.replaceAll('-', '_')}_`;
  const raw = (name) => {
    if (!NAME.test(name)) throw new Error(`Nom de collection invalide : ${name}`);
    return db.collection(prefix + name);
  };
  return {
    /** Collection du module (toutes instances). À utiliser avec précaution. */
    collection: raw,
    /** Vue limitée à une instance : filtre et champ instanceId imposés. */
    forInstance(instanceId) {
      const iid = String(instanceId);
      const scope = (f = {}) => ({ ...f, instanceId: iid });
      return {
        collection(name) {
          const c = raw(name);
          return {
            find: (f, o) => c.find(scope(f), o),
            findOne: (f, o) => c.findOne(scope(f), o),
            countDocuments: (f, o) => c.countDocuments(scope(f), o),
            insertOne: (doc) => c.insertOne({ ...doc, instanceId: iid }),
            insertMany: (docs) => c.insertMany(docs.map((d) => ({ ...d, instanceId: iid }))),
            updateOne: (f, u, o) => c.updateOne(scope(f), u, o),
            updateMany: (f, u, o) => c.updateMany(scope(f), u, o),
            deleteOne: (f) => c.deleteOne(scope(f)),
            deleteMany: (f) => c.deleteMany(scope(f)),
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
