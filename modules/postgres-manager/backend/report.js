// Extraction en LECTURE SEULE pour les rapports (outils MCP `internal`, appelés par un autre module via ctx.mcp).
// Les identifiants sont prouvés par le catalogue puis quotés, les valeurs des filtres toujours paramétrées ($n),
// et toute requête part dans `BEGIN READ ONLY` (connecteur pg).
import { run } from './client.js';
import * as M from './maintenance.js';
import { PgErr, MAX_SQL_BYTES, canReadDb, checkDbName, quoteIdent } from './validate.js';
import { prepareReadOnly, tokenize } from './sqlscan.js';

const TIMEOUT_MS = 15_000;
export const MAX_ROWS = 10_000;
const DEFAULT_ROWS = 5000;
const MAX_CELL = 2000;
const MAX_BYTES = 6 * 1024 * 1024;
const FORBIDDEN = new Set(['INSERT', 'UPDATE', 'DELETE', 'DROP', 'TRUNCATE', 'ALTER', 'EXEC', 'EXECUTE', 'GRANT']);
const OPS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

const bad = (what) => new PgErr('invalid_input', what);
const database = (name) => { if (!canReadDb(checkDbName(name))) throw new PgErr('FORBIDDEN'); return name; };

/** Requête personnalisée : règles de la console en lecture seule, plus « SELECT ou WITH uniquement » et aucun mot DDL/DML. */
export function checkReportSql(sql) {
  if (typeof sql !== 'string' || Buffer.byteLength(sql) > MAX_SQL_BYTES) throw bad('sql');
  const { text } = prepareReadOnly(sql);
  const words = tokenize(text).filter((t) => t.t === 'word').map((t) => t.v.toUpperCase());
  if (!/^(SELECT|WITH)\b/i.test(text) || words.some((w) => FORBIDDEN.has(w))) throw bad('sql');
  return text;
}

/** SELECT du constructeur visuel. `known` : noms de colonnes renvoyés par le catalogue (seuls identifiants acceptés). */
export function buildSelect({ schema, name, known, fields, whereFilters = [], periodField, period }) {
  const col = (f) => { if (!known.has(f)) throw bad('field'); return quoteIdent(f); };
  const select = fields?.length ? [...new Set(fields)].map(col).join(', ') : '*';
  const values = []; const where = [];
  const bind = (v) => `$${values.push(v)}`;
  for (const f of whereFilters) {
    const id = col(f.field);
    if (f.op === 'isNull') where.push(`${id} IS NULL`);
    else if (f.op === 'notNull') where.push(`${id} IS NOT NULL`);
    else if (f.op === 'contains') where.push(`CAST(${id} AS text) ILIKE ${bind(`%${String(f.value).replace(/[\\%_]/g, '\\$&')}%`)}`);
    else if (OPS[f.op]) where.push(`${id} ${OPS[f.op]} ${bind(f.value)}`);
    else throw bad('op');
  }
  if (periodField && period) where.push(`${col(periodField)} >= ${bind(period.from)}`, `${col(periodField)} <= ${bind(period.to)}`);
  return { text: `SELECT ${select} FROM ${quoteIdent(schema)}.${quoteIdent(name)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, values };
}

const cell = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > MAX_CELL ? `${s.slice(0, MAX_CELL)}…` : s;
};
function shape(r) {
  const rows = []; let bytes = 0; let truncated = r.truncated === true;
  for (const raw of r.rows) {
    const row = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, cell(v)]));
    bytes += JSON.stringify(row).length;
    if (bytes > MAX_BYTES) { truncated = true; break; }
    rows.push(row);
  }
  return { columns: r.columns, rows, truncated };
}

export async function extract(ctx, cfg, { database: dbName, query, fields, period, maxRows }) {
  const db = database(dbName);
  const limit = Math.min(Math.max(Math.trunc(Number(maxRows) || DEFAULT_ROWS), 1), MAX_ROWS);
  let text; let values = [];
  if (query.mode === 'sql') text = checkReportSql(query.sql);
  else if (query.mode === 'table') {
    const t = await M.describeTable(ctx, cfg, db, query.schema, query.name);
    ({ text, values } = buildSelect({ schema: t.schema, name: t.name, known: new Set(t.columns.map((c) => c.name)), fields, whereFilters: query.whereFilters, periodField: query.periodField, period }));
  } else throw bad('mode');
  return shape(await run(ctx, cfg, ({ readOnlyQuery }) => readOnlyQuery(text, { values, maxRows: limit, timeoutMs: TIMEOUT_MS }), { database: db, timeoutMs: TIMEOUT_MS }));
}

export async function introspect(ctx, cfg, { database: dbName, schema, name }) {
  if (dbName === undefined) return { databases: await M.listDatabases(ctx, cfg) };
  const db = database(dbName);
  if (name !== undefined) {
    const t = await M.describeTable(ctx, cfg, db, schema, name);
    return { fields: t.columns.map((c) => ({ name: c.name, type: c.type })) };
  }
  const objects = [];
  for (const s of (await M.listSchemas(ctx, cfg, db)).slice(0, 50)) {
    const o = await M.listSchemaObjects(ctx, cfg, db, s);
    for (const r of o.relations) objects.push({ schema: s, name: r.name, kind: /view/i.test(String(r.kind)) || ['v', 'm'].includes(r.kind) ? 'view' : 'table' });
  }
  return { objects: objects.slice(0, 1000) };
}

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
export const reportExtract = (args, ctx) => guard(() => extract(ctx, ctx.instance.config, args));
export const reportIntrospect = (args, ctx) => guard(() => introspect(ctx, ctx.instance.config, args));
