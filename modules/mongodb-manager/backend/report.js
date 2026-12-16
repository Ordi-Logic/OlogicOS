// Extraction en LECTURE SEULE pour les rapports (outils MCP `internal`, appelés par un autre module via ctx.mcp).
// Seuls `find` et `aggregate` sont émis ; filtre et pipeline passent par validate.js (liste blanche d'étapes : ni $out ni $merge).
import { run } from './client.js';
import * as A from './admin.js';
import * as V from './validate.js';

const MAX_TIME_MS = 15_000;
export const MAX_ROWS = 10_000;
const DEFAULT_ROWS = 5000;
const MAX_CELL = 2000;
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_DEPTH = 6;
const MAX_COLUMNS = 300;
const SAMPLE_SIZE = 50;

const fail = (code) => Object.assign(new Error(code), { code });
const database = (name) => { if (V.SYSTEM_DBS.has(V.checkDbName(name))) throw fail('FORBIDDEN'); return name; };
const bound = (s) => (s.length > MAX_CELL ? `${s.slice(0, MAX_CELL)}…` : s);

/** Valeur BSON terminale → cellule JSON ; `undefined` = sous-document à aplatir. */
function leaf(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return bound(v);
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (Array.isArray(v)) return bound(JSON.stringify(A.toPlain(v)));
  switch (v._bsontype) {
    case undefined: return v instanceof RegExp ? String(v) : undefined;
    case 'ObjectId': case 'ObjectID': return v.toHexString();
    case 'Decimal128': return v.toString();
    case 'Long': { const n = v.toNumber(); return Number.isSafeInteger(n) ? n : v.toString(); }
    case 'Int32': case 'Double': return v.value;
    case 'Binary': return '<binary>';
    default: return bound(JSON.stringify(A.toPlain(v)));
  }
}

/** Aplatissement en dot-notation : { client: { ville } } → { 'client.ville' }. Les tableaux restent une seule cellule. */
export function flatten(doc) {
  const out = {};
  const walk = (obj, prefix, depth) => {
    for (const [k, v] of Object.entries(obj)) {
      if (k === '__proto__') continue;
      const path = prefix ? `${prefix}.${k}` : k;
      const value = leaf(v);
      if (value !== undefined) out[path] = value;
      else if (depth < MAX_DEPTH && Object.keys(v).length) walk(v, path, depth + 1);
      else out[path] = bound(JSON.stringify(A.toPlain(v)));
    }
  };
  walk(doc, '', 1);
  return out;
}

/** Projection minimale pour les champs demandés (un parent couvre ses enfants : MongoDB refuse les collisions de chemins). */
export function projectionOf(fields) {
  if (!fields?.length) return {};
  const uniq = [...new Set(fields)].sort();
  if (uniq.some((f) => !/^[^$.\u0000][^\u0000]*$/.test(f) || f.includes('.$'))) throw fail('invalid_input');
  const kept = uniq.filter((f) => !uniq.some((p) => p !== f && f.startsWith(`${p}.`)));
  const out = Object.fromEntries(kept.map((f) => [f, 1]));
  if (!kept.includes('_id') && !kept.some((f) => f.startsWith('_id.'))) out._id = 0;
  return out;
}

/** Traduit la requête en appel de lecture validé (sans I/O). */
export function prepare(query, { fields, period, limit }) {
  if (query.mode === 'aggregate') return { mode: 'aggregate', collection: V.checkCollName(query.collection), pipeline: V.buildPipeline(query.aggregationPipeline, limit + 1) };
  if (query.mode !== 'find') throw fail('invalid_input');
  let filter = V.optObject(query.filterJson);
  if (query.periodField && period) {
    if (!/^[^$.\u0000][^$\u0000]*$/.test(query.periodField)) throw fail('invalid_input');
    filter = { $and: [filter, { [query.periodField]: { $gte: new Date(period.from), $lte: new Date(period.to) } }] };
  }
  return { mode: 'find', collection: V.checkCollName(query.collection), filter, projection: projectionOf(fields) };
}

export async function extract(ctx, cfg, { database: dbName, query, fields, period, maxRows }) {
  const db = database(dbName);
  const limit = Math.min(Math.max(Math.trunc(Number(maxRows) || DEFAULT_ROWS), 1), MAX_ROWS);
  const q = prepare(query, { fields, period, limit });
  return run(ctx, cfg, async (client) => {
    const col = client.client.db(db).collection(q.collection);
    const opts = { maxTimeMS: MAX_TIME_MS, allowDiskUse: false };
    const cursor = q.mode === 'find'
      ? col.find(q.filter, { ...opts, projection: q.projection }).limit(limit + 1)
      : col.aggregate(q.pipeline, opts);
    const rows = []; const columns = new Set(); let bytes = 0; let truncated = false;
    try {
      for await (const doc of cursor) {
        if (rows.length >= limit) { truncated = true; break; }
        const row = flatten(doc);
        bytes += JSON.stringify(row).length;
        if (bytes > MAX_BYTES) { truncated = true; break; }
        for (const k of Object.keys(row)) if (columns.size < MAX_COLUMNS) columns.add(k);
        rows.push(row);
      }
    } finally { await cursor.close().catch(() => {}); }
    return { columns: [...columns], rows, truncated };
  }, { db, timeoutMs: MAX_TIME_MS });
}

const typeOf = (v) => (v === null ? 'null' : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? 'date' : typeof v);

export async function introspect(ctx, cfg, { database: dbName, name }) {
  if (dbName === undefined) {
    return run(ctx, cfg, async (db) => ({ databases: (await A.listDatabases(db)).map((d) => d.name).filter((n) => !V.SYSTEM_DBS.has(n)) }));
  }
  const d = database(dbName);
  return run(ctx, cfg, async (db) => {
    const target = db.client.db(d);
    if (name === undefined) {
      const cols = await target.listCollections({}, { nameOnly: true }).toArray();
      return { objects: cols.filter((c) => !c.name.startsWith('system.')).slice(0, 1000).map((c) => ({ name: c.name, kind: c.type === 'view' ? 'view' : 'collection' })).sort((a, b) => a.name.localeCompare(b.name)) };
    }
    const docs = await target.collection(V.checkCollName(name)).find({}, { maxTimeMS: MAX_TIME_MS }).sort({ _id: -1 }).limit(SAMPLE_SIZE).toArray();
    const fields = new Map();
    for (const doc of docs) {
      for (const [k, v] of Object.entries(flatten(doc))) {
        if (fields.size >= MAX_COLUMNS && !fields.has(k)) continue;
        if (!fields.has(k) || fields.get(k) === 'null') fields.set(k, typeOf(v));
      }
    }
    return { fields: [...fields].map(([n, type]) => ({ name: n, type })) };
  }, { db: d, timeoutMs: MAX_TIME_MS });
}

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
export const reportExtract = (args, ctx) => guard(() => extract(ctx, ctx.instance.config, args));
export const reportIntrospect = (args, ctx) => guard(() => introspect(ctx, ctx.instance.config, args));
