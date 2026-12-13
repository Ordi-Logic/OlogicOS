// Service cœur générique `ctx.metrics` (permission `metrics:read`) : lecture SEULE des collections de métriques
// que les modules chargés déclarent dans `module.json › collections`. Aucune connaissance d'un module précis.
const FORBIDDEN_STAGES = new Set(['$out', '$merge', '$lookup', '$unionWith', '$graphLookup', '$function', '$accumulator', '$where', '$currentOp', '$listSessions', '$collStats', '$indexStats', '$planCacheStats']);
const MAX_TIME_MS = 5000;

/** Parcourt récursivement un pipeline/une expression : refuse toute clé interdite (même imbriquée). */
export function assertSafePipeline(pipeline) {
  if (!Array.isArray(pipeline) || pipeline.length > 20) throw Object.assign(new Error('pipeline invalide'), { code: 'invalid_pipeline' });
  const walk = (v, depth = 0) => {
    if (depth > 24) throw Object.assign(new Error('pipeline trop profond'), { code: 'invalid_pipeline' });
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      for (const [k, x] of Object.entries(v)) {
        if (FORBIDDEN_STAGES.has(k)) throw Object.assign(new Error(`opérateur interdit : ${k}`), { code: 'forbidden_stage' });
        walk(x, depth + 1);
      }
    }
  };
  walk(pipeline);
}

/**
 * createMetrics({ db, registry, listInstances }) → { listSources, collection }.
 * `db` = base Mongo brute ; seules les collections déclarées par un module `loaded` sont accessibles.
 */
export function createMetrics({ db, registry, listInstances }) {
  const loaded = () => [...registry.entries()].filter(([, e]) => e.status === 'loaded' && e.manifest).map(([moduleId, e]) => ({ ...e, moduleId }));
  const prefixOf = (id) => `mod_${id.replaceAll('-', '_')}_`;
  return {
    /** [{ moduleId, instances:[{id,name}], collections:[{name,timeField,ttlDays}] }] */
    async listSources() {
      const out = [];
      for (const e of loaded()) {
        const cols = (e.manifest.collections ?? []).map((c) => ({ name: c.name, timeField: c.timeField ?? 'ts', ttlDays: c.ttlDays ?? null }));
        if (!cols.length) continue;
        const insts = listInstances ? await listInstances({ moduleId: e.moduleId }) : [];
        out.push({ moduleId: e.moduleId, collections: cols, instances: insts.map((i) => ({ id: String(i.id), name: i.name, enabled: i.enabled !== false })) });
      }
      return out;
    },
    /** Handle lecture seule d'une collection déclarée. */
    collection(moduleId, name) {
      const e = registry.get(moduleId);
      const decl = e?.status === 'loaded' ? (e.manifest.collections ?? []).find((c) => c.name === name) : null;
      if (!decl) throw Object.assign(new Error('collection non déclarée'), { code: 'unknown_collection' });
      const c = db.collection(prefixOf(moduleId) + name);
      const timeField = decl.timeField ?? 'ts';
      return {
        timeField,
        find: (filter = {}, opts = {}) => c.find(filter, { ...opts, maxTimeMS: MAX_TIME_MS }),
        countDocuments: (filter = {}) => c.countDocuments(filter, { maxTimeMS: MAX_TIME_MS }),
        distinct: (field, filter = {}) => c.distinct(field, filter, { maxTimeMS: MAX_TIME_MS }),
        aggregate(pipeline, opts = {}) {
          assertSafePipeline(pipeline);
          return c.aggregate(pipeline, { ...opts, maxTimeMS: MAX_TIME_MS });
        },
      };
    },
  };
}
