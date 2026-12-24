/**
 * Bail du maître actif : collection `system_master_lease`. Un seul nœud à la fois porte le rôle de maître (planificateur, coordinateur,
 * canal des satellites). Toutes les échéances sont calculées avec l'heure du SERVEUR MongoDB (`$$NOW`) : les horloges des nœuds n'interviennent
 * jamais. Écritures en `majority` : un bail accordé survit à l'élection d'un nouveau primaire du replica set.
 *
 * Documents : `lease` (bail), `cluster` (identifiant de la base), `config` (retour automatique), `node:<id>` (présence d'un nœud maître).
 * Bail : `{ holder, bootId, term, version, expiresAt, requestedTo, transferTo, transferUntil }`
 *  - `requestedTo` : bascule demandée ; le maître actif s'arrête proprement puis libère le bail au profit de ce nœud ;
 *  - `transferTo` / `transferUntil` : bail libéré, réservé à ce nœud jusqu'à l'échéance (ensuite, tout nœud prêt peut le prendre).
 */
import { randomUUID } from 'node:crypto';

export const LEASE_TTL_MS = 30_000;
const COLLECTION = 'system_master_lease';
const inMs = (ms) => ({ $add: ['$$NOW', ms] });
const lit = (v) => ({ $literal: v });

/** Règle unique d'attribution (partagée par la version mémoire) : `now` en ms, `l` = bail lu. */
export function canTake(l, { holder, allowSelf = false, force = false }, now) {
  if (force) return true;
  const reserved = l.transferTo != null && l.transferTo !== holder && +l.transferUntil > now;
  if (reserved) return false;
  return +l.expiresAt <= now || (allowSelf && l.holder === holder);
}

export function createMongoLeaseStore(db) {
  const col = db.collection(COLLECTION, { writeConcern: { w: 'majority', wtimeoutMS: 8000 } });
  const satellites = db.collection('system_satellites');
  const withRemaining = [{ $addFields: { remainingMs: { $subtract: ['$expiresAt', '$$NOW'] }, transferMs: { $subtract: [{ $ifNull: ['$transferUntil', '$$NOW'] }, '$$NOW'] } } }];
  const insertOnce = (doc) => col.insertOne(doc).catch((e) => { if (e?.code !== 11000) throw e; });
  return {
    async ensure() {
      await insertOnce({ _id: 'lease', holder: null, bootId: null, term: 0, version: null, expiresAt: new Date(0), requestedTo: null, transferTo: null, transferUntil: null });
      await insertOnce({ _id: 'cluster', value: randomUUID() });
    },
    clusterId: async () => (await col.findOne({ _id: 'cluster' }))?.value ?? null,
    read: async () => (await col.aggregate([{ $match: { _id: 'lease' } }, ...withRemaining]).toArray())[0] ?? null,
    /** Prise atomique : retourne le bail obtenu, sinon null. */
    async acquire({ holder, bootId, version = null, allowSelf = false, force = false, ttlMs = LEASE_TTL_MS }) {
      const free = { $or: [{ $eq: [{ $ifNull: ['$transferTo', null] }, null] }, { $eq: ['$transferTo', lit(holder)] }, { $lte: ['$transferUntil', '$$NOW'] }] };
      const cond = { $and: [free, { $or: [{ $lte: ['$expiresAt', '$$NOW'] }, ...(allowSelf ? [{ $eq: ['$holder', lit(holder)] }] : [])] }] };
      return col.findOneAndUpdate(force ? { _id: 'lease' } : { _id: 'lease', $expr: cond }, [{ $set: {
        term: { $cond: [{ $eq: ['$holder', lit(holder)] }, '$term', { $add: ['$term', 1] }] }, previous: { $cond: [{ $eq: ['$holder', lit(holder)] }, '$previous', '$holder'] },
        holder: lit(holder), bootId: lit(bootId), version: lit(version), since: '$$NOW', expiresAt: inMs(ttlMs), requestedTo: null, transferTo: null, transferUntil: null, holdUntil: null,
      } }], { returnDocument: 'after' });
    },
    /** Renouvellement : null si le bail appartient désormais à un autre (ou à un autre démarrage du même nœud). */
    renew: ({ holder, bootId, ttlMs = LEASE_TTL_MS }) => col.findOneAndUpdate({ _id: 'lease', holder, bootId }, [{ $set: { expiresAt: { $max: ['$holdUntil', inMs(ttlMs)] } } }], { returnDocument: 'after' }),
    /** Prolonge le bail pendant un redémarrage voulu (mise à jour) : pas de basculement inutile. */
    hold: ({ holder, bootId, ms }) => col.updateOne({ _id: 'lease', holder, bootId }, [{ $set: { expiresAt: inMs(ms), holdUntil: inMs(ms) } }]),
    /** Libère le bail, réservé à `to` pendant `graceMs`. */
    release: ({ holder, bootId, to = null, graceMs = 60_000 }) => col.updateOne({ _id: 'lease', holder, bootId }, [{ $set: { expiresAt: '$$NOW', holdUntil: null, requestedTo: null, transferTo: lit(to), transferUntil: inMs(graceMs) } }]),
    requestTransfer: async (to) => (await col.updateOne({ _id: 'lease' }, { $set: { requestedTo: to } })).matchedCount > 0,

    /** Présence d'un nœud maître (actif ou en veille) : état public, jamais de secret. */
    saveNode: (id, set) => col.updateOne({ _id: `node:${id}` }, [{ $set: { ...Object.fromEntries(Object.entries(set).map(([k, v]) => [k, lit(v)])), nodeId: lit(id), lastSeenAt: '$$NOW' } }], { upsert: true }),
    listNodes: async () => (await col.aggregate([{ $match: { nodeId: { $exists: true } } }, { $addFields: { ageMs: { $subtract: ['$$NOW', '$lastSeenAt'] } } }, { $project: { _id: 0 } }]).toArray()),
    removeNode: (id) => col.deleteOne({ _id: `node:${id}` }),
    getConfig: async () => { const c = await col.findOne({ _id: 'config' }); return { failback: c?.failback === true, failbackDelaySeconds: c?.failbackDelaySeconds ?? 300 }; },
    setConfig: (set) => col.updateOne({ _id: 'config' }, { $set: set }, { upsert: true }),
    /** Satellites désignés maîtres secondaires, par priorité. */
    secondaries: async () => (await satellites.find({ 'masterRole.enabled': true, status: { $ne: 'revoked' } }).project({ name: 1, masterRole: 1 }).sort({ 'masterRole.priority': 1, _id: 1 }).toArray())
      .map((s) => ({ id: String(s._id), name: s.name, priority: s.masterRole.priority, channelUrl: s.masterRole.channelUrl })),
  };
}

/** Version mémoire (tests, serveurs sans base) : mêmes règles, horloge injectable. */
export function createMemoryLeaseStore({ clock = () => Date.now(), secondaries = async () => [] } = {}) {
  let l = null; const nodes = new Map(); let config = { failback: false, failbackDelaySeconds: 300 }; const cid = randomUUID();
  const mine = (o) => l && l.holder === o.holder && l.bootId === o.bootId;
  const out = () => ({ ...l, expiresAt: new Date(l.expiresAt), remainingMs: l.expiresAt - clock(), transferMs: (l.transferUntil ?? clock()) - clock() });
  return {
    async ensure() { l ??= { holder: null, bootId: null, term: 0, version: null, expiresAt: 0, requestedTo: null, transferTo: null, transferUntil: null }; },
    clusterId: async () => cid,
    read: async () => (l ? out() : null),
    async acquire({ holder, bootId, version = null, allowSelf = false, force = false, ttlMs = LEASE_TTL_MS }) {
      if (!l || !canTake(l, { holder, allowSelf, force }, clock())) return null;
      const same = l.holder === holder;
      l = { holder, bootId, version, term: same ? l.term : l.term + 1, previous: same ? l.previous : l.holder, since: new Date(clock()), expiresAt: clock() + ttlMs, holdUntil: null, requestedTo: null, transferTo: null, transferUntil: null };
      return out();
    },
    async renew(o) { if (!mine(o)) return null; l.expiresAt = Math.max(l.holdUntil ?? 0, clock() + (o.ttlMs ?? LEASE_TTL_MS)); return out(); },
    async hold(o) { if (mine(o)) { l.expiresAt = clock() + o.ms; l.holdUntil = l.expiresAt; } },
    async release({ to = null, graceMs = 60_000, ...o }) { if (mine(o)) Object.assign(l, { expiresAt: clock(), holdUntil: null, requestedTo: null, transferTo: to, transferUntil: clock() + graceMs }); },
    async requestTransfer(to) { if (!l) return false; l.requestedTo = to; return true; },
    async saveNode(id, set) { nodes.set(id, { ...nodes.get(id), ...set, nodeId: id, lastSeenAt: new Date(clock()) }); },
    listNodes: async () => [...nodes.values()].map((n) => ({ ...n, ageMs: clock() - +n.lastSeenAt })),
    async removeNode(id) { nodes.delete(id); },
    getConfig: async () => ({ ...config }),
    async setConfig(set) { config = { ...config, ...set }; },
    secondaries,
  };
}
