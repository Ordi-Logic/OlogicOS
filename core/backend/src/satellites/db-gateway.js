import { withFollowers } from './hosting.js';
import { executionSatellites } from '../cluster/placement.js';
import { dec, enc } from './wire.js';

const READ = new Set(['find', 'findOne', 'countDocuments']);
const WRITE = new Set(['insertOne', 'insertMany', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany']);
const FORBIDDEN_KEY = /^\$(where|function|accumulator)$/;
const MAX_LIMIT = 10_000;
const MAX_TIME_MS = 10_000;
const COLLECTION = /^mod_[a-z0-9_]{1,80}$/;

const clean = (v, depth = 0) => {
  if (depth > 10) return false;
  if (Array.isArray(v)) return v.every((x) => clean(x, depth + 1));
  if (v && typeof v === 'object' && v.constructor === Object) return Object.entries(v).every(([k, x]) => !FORBIDDEN_KEY.test(k) && clean(x, depth + 1));
  return true;
};

/**
 * Passerelle MongoDB du maître pour les satellites (qui n'ont pas de base). Un satellite ne peut toucher QUE :
 *  - des collections `mod_<module>_*` de modules dont il héberge au moins une instance ;
 *  - des documents dont `instanceId` est une instance qui lui est assignée (filtre ou document, selon l'opération).
 * Les opérateurs `$where`/`$function` sont refusés ; lectures bornées (limite, `maxTimeMS`). Erreurs : codes génériques.
 */
export function createDbGateway({ db, registry, instancesRepo, ttlMs = 5000, clock = Date.now, isServed = () => false }) {
  let snap = { at: 0, byId: new Map() };
  async function owners() {
    if (clock() - snap.at < ttlMs) return snap.byId;
    const byId = new Map();
    for (const i of await instancesRepo.list({})) { const sats = executionSatellites(i); if (sats.length) byId.set(String(i._id), { satellites: new Set(sats), moduleId: i.moduleId }); }
    snap = { at: clock(), byId };
    return byId;
  }
  const invalidate = () => { snap = { at: 0, byId: snap.byId }; };
  const fail = (code) => Object.assign(new Error(code), { code });

  /** L'instance `instanceId` (du module `moduleId` si fourni) est-elle assignée à ce satellite ? */
  async function owns(satelliteId, instanceId, moduleId = null) {
    const o = (await owners()).get(String(instanceId));
    return Boolean(o && o.satellites.has(String(satelliteId)) && (!moduleId || o.moduleId === moduleId));
  }
  async function hostedModules(satelliteId) {
    return withFollowers(registry, new Set([...(await owners()).values()].filter((o) => o.satellites.has(String(satelliteId))).map((o) => o.moduleId)));
  }

  async function handle(satelliteId, msg) {
    try {
      const { collection, op } = msg ?? {};
      const args = dec(msg.args ?? '[]');
      if (typeof collection !== 'string' || !COLLECTION.test(collection) || !Array.isArray(args) || !(READ.has(op) || WRITE.has(op))) throw fail('BAD_REQUEST');
      const hosted = await hostedModules(satelliteId);
      const moduleId = [...hosted].find((m) => collection.startsWith(`mod_${m.replaceAll('-', '_')}_`));
      if (!moduleId || !registry.get(moduleId)) throw fail('FORBIDDEN');
      if (!clean(args)) throw fail('BAD_REQUEST');
      // Collection « en écriture seule » (manifeste `satellite.writeOnlyCollections`, ex. journal d'audit d'un bastion) : insertion libre,
      // mise à jour par clé exacte (`$set`, sans upsert) ; jamais de lecture ni de suppression. Hors liste : règles par instance ci-dessous.
      const wo = (registry.get(moduleId).manifest.satellite?.writeOnlyCollections ?? []).find((c) => collection === `mod_${moduleId.replaceAll('-', '_')}_${c.name}`);
      if (wo) {
        const f = args[0];
        if (op === 'insertOne' && f && typeof f === 'object' && typeof f[wo.key] === 'string' && !('instanceId' in f)) return { ok: true, value: enc((await db.collection(collection).insertOne(f)) ?? null) };
        if (op === 'updateOne' && f && Object.keys(f).length === 1 && typeof f[wo.key] === 'string' && Object.keys(args[1] ?? {}).join() === '$set' && !args[2]?.upsert) {
          return { ok: true, value: enc((await db.collection(collection).updateOne(f, args[1])) ?? null) };
        }
        throw fail('FORBIDDEN');
      }
      // Collection « par utilisateur » (manifeste `satellite.userCollections`, ex. favoris/récents) : lecture et écriture d'UN document
      // `{ <key>: userId }`, seulement pour un utilisateur que CE satellite sert (jamais de balayage, jamais d'autre utilisateur).
      const uc = (registry.get(moduleId).manifest.satellite?.userCollections ?? []).find((c) => collection === `mod_${moduleId.replaceAll('-', '_')}_${c.name}`);
      if (uc) {
        const f = args[0]; const uid = f && typeof f === 'object' ? f[uc.key] : null;
        if (typeof uid !== 'string' || Object.keys(f).length !== 1 || !isServed(satelliteId, uid)) throw fail('FORBIDDEN');
        if (op === 'findOne') return { ok: true, value: enc((await db.collection(collection).findOne(f, { maxTimeMS: MAX_TIME_MS })) ?? null) };
        if (op === 'updateOne' && Object.keys(args[1] ?? {}).join() === '$set' && args[1].$set?.[uc.key] === uid) return { ok: true, value: enc((await db.collection(collection).updateOne(f, args[1], args[2]?.upsert ? { upsert: true } : undefined)) ?? null) };
        throw fail('FORBIDDEN');
      }
      const col = db.collection(collection);
      const filter = args[0] && typeof args[0] === 'object' ? args[0] : {};

      // Filtre : si `instanceId` y figure, c'est une instance de CE satellite (jamais un opérateur ni l'instance d'un autre site).
      if ('instanceId' in filter && (typeof filter.instanceId !== 'string' || !(await owns(satelliteId, filter.instanceId, moduleId)))) throw fail('FORBIDDEN');
      if (op === 'insertOne' || op === 'insertMany') {
        const docs = op === 'insertOne' ? [args[0]] : args[0];
        if (!Array.isArray(docs) || docs.length > 1000) throw fail('BAD_REQUEST');
        for (const d of docs) if (!d || typeof d.instanceId !== 'string' || !(await owns(satelliteId, d.instanceId, moduleId))) throw fail('FORBIDDEN');
      }
      if (op.startsWith('update') && JSON.stringify(args[1] ?? {}).includes('"instanceId"')) throw fail('FORBIDDEN'); // on ne déplace pas un document vers une autre instance
      if (WRITE.has(op) && !op.startsWith('insert') && typeof filter.instanceId !== 'string') throw fail('FORBIDDEN'); // pas de modification/suppression transversale

      let value;
      if (op === 'find') {
        const o = args[1] ?? {};
        let cur = col.find(filter, { projection: o.projection, maxTimeMS: MAX_TIME_MS });
        if (o.sort) cur = cur.sort(o.sort);
        if (Number.isInteger(o.skip) && o.skip > 0) cur = cur.skip(o.skip);
        value = await cur.limit(Math.min(Number.isInteger(o.limit) && o.limit > 0 ? o.limit : MAX_LIMIT, MAX_LIMIT)).toArray();
      } else if (op === 'findOne') value = await col.findOne(filter, { ...(args[1] ?? {}), maxTimeMS: MAX_TIME_MS });
      else if (op === 'countDocuments') value = await col.countDocuments(filter, { maxTimeMS: MAX_TIME_MS });
      else if (op === 'insertOne') value = await col.insertOne(args[0]);
      else if (op === 'insertMany') value = await col.insertMany(args[0], { ordered: false });
      else value = await col[op](filter, ...(op.startsWith('update') ? [args[1], args[2]] : [args[1]]).filter((x) => x !== undefined));
      return { ok: true, value: enc(value ?? null) };
    } catch (e) {
      return { ok: false, code: e.code && /^[A-Z_]+$/.test(String(e.code)) ? e.code : 'DB_ERROR' };
    }
  }

  return { handle, owns, hostedModules, invalidate };
}
