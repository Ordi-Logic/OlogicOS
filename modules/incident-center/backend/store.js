import { randomUUID } from 'node:crypto';

const copy = (d) => (d ? structuredClone(d) : d);
export const TIMELINE_MAX = 200;

/**
 * Accès aux collections du module (mod_incident_center_{incidents,maintenances,policies}) — jamais d'autre collection.
 * Écritures en lecture-modification-écriture (`$set` seul) : le moteur sérialise toutes les mutations d'incident.
 */
export function createStore(ctx) {
  const incidents = () => ctx.db.collection('incidents');
  const maintenances = () => ctx.db.collection('maintenances');
  const policies = () => ctx.db.collection('policies');
  const pending = () => ctx.db.collection('pending');
  const save = async (col, doc) => { const { _id, ...rest } = copy(doc); await col.updateOne({ _id }, { $set: rest }, { upsert: true }); };
  return {
    newId: () => randomUUID(),
    async ensureIndexes() {
      const c = incidents();
      if (typeof c.createIndex !== 'function') return;
      await Promise.all([
        c.createIndex({ fingerprint: 1, active: 1 }),
        c.createIndex({ active: 1, severity: 1 }),
        c.createIndex({ resolvedAt: 1 }),
        c.createIndex({ fingerprint: 1, resolvedAt: -1 }),
        pending().createIndex({ lastSeenAt: 1 }, { expireAfterSeconds: 7 * 86_400 }), // filet de sécurité : une observation orpheline disparaît
      ]).catch(() => {});
    },
    // Incidents
    saveIncident: (doc) => save(incidents(), doc),
    async getIncident(id) { return copy(await incidents().findOne({ _id: String(id) })); },
    async findActiveByFingerprint(fp) { return copy(await incidents().findOne({ fingerprint: fp, active: true })); },
    async listActive() { return (await incidents().find({ active: true }).toArray()).map(copy); },
    async listResolved({ since, limit = 200 } = {}) {
      const f = { active: false };
      if (since) f.resolvedAt = { $gte: since };
      return (await incidents().find(f, { sort: { resolvedAt: -1 }, limit }).toArray()).map(copy);
    },
    async childrenOf(id) { return (await incidents().find({ parentIncidentId: String(id) }).toArray()).map(copy); },
    async purgeResolved(before) { await incidents().deleteMany({ active: false, resolvedAt: { $lt: before } }); },
    async findResolvedSince(fp, since) { return copy(await incidents().findOne({ fingerprint: fp, active: false, resolvedAt: { $gte: since } })); },
    // Anomalies en observation (anti-battement) : clé = `${module}:${instance}:${règle}:${entité}`
    savePending: (doc) => save(pending(), doc),
    async getPending(key) { return copy(await pending().findOne({ _id: String(key) })); },
    async listPending() { return (await pending().find({}).toArray()).map(copy); },
    async deletePending(key) { await pending().deleteMany({ _id: String(key) }); },
    // Maintenances
    saveMaintenance: (doc) => save(maintenances(), doc),
    async getMaintenance(id) { return copy(await maintenances().findOne({ _id: String(id) })); },
    async listMaintenances() { return (await maintenances().find({}).toArray()).map(copy); },
    async deleteMaintenance(id) { await maintenances().deleteMany({ _id: String(id) }); },
    // Politiques d'escalade
    savePolicy: (doc) => save(policies(), doc),
    async getPolicy(id) { return copy(await policies().findOne({ _id: String(id) })); },
    async listPolicies() { return (await policies().find({}).toArray()).map(copy).sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100)); },
    async deletePolicy(id) { await policies().deleteMany({ _id: String(id) }); },
  };
}

/** Vue publique : `id` au lieu de `_id`. */
export const toPublic = (d) => { if (!d) return d; const { _id, ...rest } = d; return { id: _id, ...rest }; };

/** Ajoute une entrée immuable à la chronologie (plafonnée : on garde la création + les plus récentes). */
export function pushTimeline(inc, entry) {
  inc.timeline.push({ at: new Date(), by: 'system', ...entry });
  if (inc.timeline.length > TIMELINE_MAX) inc.timeline.splice(1, inc.timeline.length - TIMELINE_MAX);
}
