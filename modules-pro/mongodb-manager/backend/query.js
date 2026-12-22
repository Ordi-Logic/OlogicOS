// Préparation (validation) et exécution des requêtes de lecture — partagées par les routes et le MCP.
import { run } from './client.js';
import * as A from './admin.js';
import * as V from './validate.js';

/** Valide un corps de requête : find (filtre/projection/tri) ou aggregate (pipeline en liste blanche). */
export function prepare(body, { maxLimit = V.MAX_UI_LIMIT, defaultLimit = 20 } = {}) {
  const database = V.checkDbName(body.database);
  const collection = V.checkCollName(body.collection);
  const mode = body.mode ?? 'find';
  if (mode !== 'find' && mode !== 'aggregate') throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  if (mode === 'aggregate') return { mode, database, collection, pipeline: V.buildPipeline(body.pipeline, maxLimit) };
  return {
    mode, database, collection,
    filter: V.optObject(body.filter), projection: V.checkProjection(body.projection), sort: V.checkSort(body.sort),
    skip: V.clampInt(body.skip, 0, 1_000_000, 0), limit: V.clampInt(body.limit, 1, maxLimit, Math.min(defaultLimit, maxLimit)),
  };
}

export function execute(ctx, cfg, q, { explain = false } = {}) {
  return run(ctx, cfg, async (db) => {
    if (explain) return { explain: await (q.mode === 'find' ? A.explainFind(db, q) : A.explainAggregate(db, q)) };
    return q.mode === 'find' ? A.find(db, q) : A.aggregate(db, q);
  }, { db: q.database });
}
