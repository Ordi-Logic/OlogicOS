// Opérations d'exploration et d'administration. Toutes prennent `db` (fourni par ctx.connectors.mongo.withDb) ;
// `db.client.db(nom)` donne accès aux autres bases du même client poolé.
import { EJSON } from 'bson';
import { redact } from './validate.js';

export const MAX_MS = 10_000;
const MAX_RESULT_BYTES = 1_000_000;
const MAX_COLLECTIONS = 200;
const sub = (db, name) => db.client.db(name);

/** BSON → JSON simple (ObjectId → {"$oid"}, Date → ISO) : relaxed EJSON. */
export const toPlain = (v) => EJSON.serialize(v, { relaxed: true });

export async function listDatabases(db) {
  const r = await sub(db, 'admin').admin().listDatabases();
  return r.databases.map((d) => ({ name: d.name, sizeOnDisk: d.sizeOnDisk ?? null, empty: !!d.empty }));
}

async function pool(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export async function listCollections(db, dbName) {
  const d = sub(db, dbName);
  const cols = (await d.listCollections({}, { nameOnly: false }).toArray()).filter((c) => !c.name.startsWith('system.')).slice(0, MAX_COLLECTIONS);
  return pool(cols, 4, async (c) => {
    const base = { name: c.name, type: c.type ?? 'collection', count: null, sizeB: null, storageB: null, indexB: null, indexes: null, avgObjB: null };
    if (c.type === 'view') return base;
    try {
      const s = await d.command({ collStats: c.name, maxTimeMS: 5000 });
      return { ...base, count: s.count ?? null, sizeB: s.size ?? null, storageB: s.storageSize ?? null, indexB: s.totalIndexSize ?? null, indexes: s.nindexes ?? null, avgObjB: s.avgObjSize ?? null };
    } catch { return base; }
  });
}

async function runCursorList(cursor) {
  const docs = []; let bytes = 0; let truncated = false;
  for await (const doc of cursor) {
    const plain = toPlain(doc);
    bytes += JSON.stringify(plain).length;
    if (bytes > MAX_RESULT_BYTES) { truncated = true; break; }
    docs.push(plain);
  }
  await cursor.close().catch(() => {});
  return { documents: docs, truncated };
}

export async function find(db, { database, collection, filter = {}, projection = {}, sort = {}, skip = 0, limit }) {
  const cur = sub(db, database).collection(collection).find(filter, { projection, maxTimeMS: MAX_MS, allowDiskUse: false });
  if (Object.keys(sort).length) cur.sort(sort);
  const r = await runCursorList(cur.skip(skip).limit(limit));
  return { ...r, count: r.documents.length };
}

export async function aggregate(db, { database, collection, pipeline }) {
  const cur = sub(db, database).collection(collection).aggregate(pipeline, { maxTimeMS: MAX_MS, allowDiskUse: false });
  const r = await runCursorList(cur);
  return { ...r, count: r.documents.length };
}

export async function explainFind(db, { database, collection, filter = {}, projection = {}, sort = {}, skip = 0, limit }) {
  const cur = sub(db, database).collection(collection).find(filter, { projection, maxTimeMS: MAX_MS });
  if (Object.keys(sort).length) cur.sort(sort);
  return summarizePlan(await cur.skip(skip).limit(limit).explain('executionStats'));
}

export async function explainAggregate(db, { database, collection, pipeline }) {
  const cur = sub(db, database).collection(collection).aggregate(pipeline, { maxTimeMS: MAX_MS });
  return summarizePlan(await cur.explain('executionStats'));
}

function findKey(o, key, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 10) return undefined;
  if (key in o) return o[key];
  for (const v of Array.isArray(o) ? o : Object.values(o)) {
    const r = findKey(v, key, depth + 1);
    if (r !== undefined) return r;
  }
  return undefined;
}

function walkStages(n, out, depth = 0) {
  if (!n || typeof n !== 'object' || depth > 12) return;
  if (n.queryPlan) walkStages(n.queryPlan, out, depth + 1);
  if (typeof n.stage === 'string') out.push({ stage: n.stage, indexName: n.indexName ?? null });
  if (n.inputStage) walkStages(n.inputStage, out, depth + 1);
  for (const s of n.inputStages ?? []) walkStages(s, out, depth + 1);
  for (const s of n.shards ?? []) walkStages(s.winningPlan ?? s, out, depth + 1);
}

/** Résumé normalisé d'un explain("executionStats") : IXSCAN vs COLLSCAN, documents examinés, durée. */
export function summarizePlan(ex) {
  const stats = findKey(ex, 'executionStats') ?? {};
  const stages = [];
  walkStages(findKey(ex, 'winningPlan'), stages);
  const names = stages.map((s) => s.stage);
  const collScan = names.includes('COLLSCAN');
  const usesIndex = names.includes('IXSCAN') || names.includes('DISTINCT_SCAN') || names.includes('IDHACK') || names.includes('EXPRESS_IXSCAN');
  const stage = collScan ? 'COLLSCAN' : usesIndex ? (names.includes('IDHACK') ? 'IDHACK' : 'IXSCAN') : names.at(-1) ?? null;
  return {
    stage, collScan, usesIndex, stages: names,
    indexName: stages.find((s) => s.indexName)?.indexName ?? null,
    nReturned: stats.nReturned ?? null, totalDocsExamined: stats.totalDocsExamined ?? null,
    totalKeysExamined: stats.totalKeysExamined ?? null, executionTimeMillis: stats.executionTimeMillis ?? null,
  };
}

export async function listIndexes(db, dbName, coll) {
  const d = sub(db, dbName);
  const [idx, stats] = await Promise.all([
    d.collection(coll).indexes(),
    d.command({ collStats: coll, maxTimeMS: 5000 }).catch(() => ({})),
  ]);
  return idx.map((i) => ({
    name: i.name, key: toPlain(i.key), unique: !!i.unique, sparse: !!i.sparse,
    ttl: typeof i.expireAfterSeconds === 'number' ? i.expireAfterSeconds : null,
    partial: !!i.partialFilterExpression, sizeB: stats.indexSizes?.[i.name] ?? null,
  }));
}

export async function createIndex(db, dbName, coll, { keys, options }) {
  const name = await sub(db, dbName).collection(coll).createIndex(keys, { ...options, maxTimeMS: 60_000 });
  return { name };
}

export async function dropIndex(db, dbName, coll, name) {
  await sub(db, dbName).collection(coll).dropIndex(name);
  return { name };
}

/** Opérations actives normalisées ; la commande est expurgée (forme seulement, jamais les valeurs). */
export async function currentOps(db, { minSecs = 0 } = {}) {
  const r = await sub(db, 'admin').command({ currentOp: 1, active: true, maxTimeMS: 5000 });
  return (r.inprog ?? [])
    .filter((o) => o.op && o.op !== 'none' && !o.command?.currentOp && !o.command?.hello && !o.command?.isMaster && !String(o.ns ?? '').startsWith('local.oplog'))
    .map((o) => ({
      opid: o.opid, ns: o.ns ?? '', op: o.op, type: o.type ?? null, desc: o.desc ?? null,
      secs: o.secs_running ?? 0, waiting: !!o.waitingForLock, planSummary: o.planSummary ?? null,
      client: o.client ?? null, command: o.command ? redact(o.command) : null,
    }))
    .filter((o) => o.secs >= minSecs)
    .sort((a, b) => b.secs - a.secs)
    .slice(0, 100);
}

export async function killOp(db, opid) {
  await sub(db, 'admin').command({ killOp: 1, op: opid });
  return { opid };
}

/** Entrées récentes de system.profile (si le profilage est actif) au-delà du seuil. */
export async function slowProfile(db, dbName, thresholdMs, limit = 20) {
  try {
    const rows = await sub(db, dbName).collection('system.profile').find({ millis: { $gte: thresholdMs } }, { maxTimeMS: 5000 }).sort({ ts: -1 }).limit(limit).toArray();
    return rows.map((p) => ({
      ns: p.ns, op: p.op, millis: p.millis, planSummary: p.planSummary ?? null, docsExamined: p.docsExamined ?? null,
      keysExamined: p.keysExamined ?? null, nreturned: p.nreturned ?? null, ts: p.ts instanceof Date ? p.ts.toISOString() : null,
      command: p.command ? redact(p.command) : null,
    }));
  } catch { return []; }
}
