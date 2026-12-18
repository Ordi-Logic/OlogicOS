import { dec, enc } from '../satellites/wire.js';

/**
 * « Base de données » du satellite : objet compatible avec `createScopedDb` (collection(nom) → find/findOne/insert…), dont chaque
 * opération est exécutée sur le maître par procuration (`db-gateway.js`, qui borne collections et instances). Aucun accès direct à Mongo.
 */
export function createRemoteDb({ call, spool = null }) {
  const run = async (collection, op, args) => {
    let r;
    try { r = await call('db', { collection, op, args: enc(args) }); } catch (e) {
      // Lien coupé : les INSERTIONS (métriques) sont mises de côté sur disque et rejouées à la reconnexion ; le reste échoue franchement.
      if (spool && (op === 'insertOne' || op === 'insertMany') && spool.append({ collection, op, args: enc(args) })) return { acknowledged: true, queued: true };
      throw e;
    }
    if (!r?.ok) throw Object.assign(new Error(r?.code ?? 'DB_ERROR'), { code: r?.code ?? 'DB_ERROR' });
    return dec(r.value);
  };
  return {
    collection(name) {
      const find = (filter, options = {}) => {
        const spec = { projection: options.projection ?? options.project, sort: options.sort, limit: options.limit, skip: options.skip };
        let mapFn = null; let rows = null; let pos = 0;
        const load = async () => { if (!rows) { rows = await run(name, 'find', [filter ?? {}, spec]); if (mapFn) rows = rows.map(mapFn); } return rows; };
        const cur = {
          sort: (s) => { spec.sort = s; return cur; },
          limit: (n) => { spec.limit = n; return cur; },
          skip: (n) => { spec.skip = n; return cur; },
          project: (p) => { spec.projection = p; return cur; },
          map: (fn) => { mapFn = fn; return cur; },
          toArray: async () => [...(await load())],
          next: async () => ((await load())[pos++] ?? null),
          hasNext: async () => pos < (await load()).length,
          forEach: async (fn) => { for (const d of await load()) await fn(d); },
          async *[Symbol.asyncIterator]() { yield* await load(); },
        };
        return cur;
      };
      return {
        collectionName: name,
        find,
        findOne: (f, o) => run(name, 'findOne', [f ?? {}, o]),
        countDocuments: (f, o) => run(name, 'countDocuments', [f ?? {}, o]),
        insertOne: (d) => run(name, 'insertOne', [d]),
        insertMany: (docs, o) => run(name, 'insertMany', [docs, o]),
        updateOne: (f, u, o) => run(name, 'updateOne', [f, u, o]),
        updateMany: (f, u, o) => run(name, 'updateMany', [f, u, o]),
        deleteOne: (f) => run(name, 'deleteOne', [f]),
        deleteMany: (f) => run(name, 'deleteMany', [f]),
        createIndex: async () => null, // les index sont créés par le maître
      };
    },
    listCollections: () => ({ toArray: async () => [] }),
  };
}
