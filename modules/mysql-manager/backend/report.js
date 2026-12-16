// Extraction en LECTURE SEULE pour les rapports (outils MCP `internal`, appelés par un autre module via ctx.mcp).
// Les identifiants sont prouvés par information_schema puis quotés, les valeurs des filtres toujours paramétrées (?),
// et toute requête part dans `START TRANSACTION READ ONLY` (connecteur mysql, userQuery).
import { run } from './client.js';
import * as M from './maintenance.js';
import { MyErr, MAX_SQL_BYTES, checkDbName, quoteIdent } from './validate.js';
import { prepareReadOnly, tokenize } from './sqlscan.js';

const TIMEOUT_MS = 15_000;
export const MAX_ROWS = 10_000;
const DEFAULT_ROWS = 5000;
const MAX_CELL = 2000;
const MAX_BYTES = 6 * 1024 * 1024;
const FORBIDDEN = new Set(['INSERT', 'UPDATE', 'DELETE', 'DROP', 'TRUNCATE', 'ALTER', 'EXEC', 'EXECUTE', 'GRANT']);
const OPS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

const bad = (what) => new MyErr('invalid_input', what);

/** Requête personnalisée : règles de la console en lecture seule, plus « SELECT ou WITH uniquement » et aucun mot DDL/DML. */
export function checkReportSql(sql) {
  if (typeof sql !== 'string' || Buffer.byteLength(sql) > MAX_SQL_BYTES) throw bad('sql');
  const { text } = prepareReadOnly(sql);
  const toks = tokenize(text).filter((t) => t.t !== 'ws');
  // INSERT(…) est une fonction de chaîne MySQL : le scanner l'autorise déjà sous cette forme.
  const hit = toks.some((t, i) => t.t === 'word' && FORBIDDEN.has(t.v.toUpperCase()) && !(t.v.toUpperCase() === 'INSERT' && toks[i + 1]?.v === '('));
  if (!/^(SELECT|WITH)\b/i.test(text) || hit) throw bad('sql');
  return text;
}

const sqlDate = (iso) => new Date(iso).toISOString().slice(0, 19).replace('T', ' ');

/** SELECT du constructeur visuel. `known` : noms de colonnes renvoyés par le catalogue (seuls identifiants acceptés). */
export function buildSelect({ database, name, known, fields, whereFilters = [], periodField, period }) {
  const col = (f) => { if (!known.has(f)) throw bad('field'); return quoteIdent(f); };
  const select = fields?.length ? [...new Set(fields)].map(col).join(', ') : '*';
  const values = []; const where = [];
  const bind = (v) => { values.push(v); return '?'; };
  for (const f of whereFilters) {
    const id = col(f.field);
    if (f.op === 'isNull') where.push(`${id} IS NULL`);
    else if (f.op === 'notNull') where.push(`${id} IS NOT NULL`);
    else if (f.op === 'contains') where.push(`CAST(${id} AS CHAR) LIKE ${bind(`%${String(f.value).replace(/[\\%_]/g, '\\$&')}%`)}`);
    else if (OPS[f.op]) where.push(`${id} ${OPS[f.op]} ${bind(f.value)}`);
    else throw bad('op');
  }
  if (periodField && period) where.push(`${col(periodField)} >= ${bind(sqlDate(period.from))}`, `${col(periodField)} <= ${bind(sqlDate(period.to))}`);
  return { text: `SELECT ${select} FROM ${quoteIdent(database)}.${quoteIdent(name)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, values };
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
  const db = checkDbName(dbName);
  const limit = Math.min(Math.max(Math.trunc(Number(maxRows) || DEFAULT_ROWS), 1), MAX_ROWS);
  let text; let values = [];
  if (query.mode === 'sql') text = checkReportSql(query.sql);
  else if (query.mode === 'table') {
    const t = await M.describeTable(ctx, cfg, db, query.name);
    ({ text, values } = buildSelect({ database: t.database, name: t.table, known: new Set(t.columns.map((c) => c.name)), fields, whereFilters: query.whereFilters, periodField: query.periodField, period }));
  } else throw bad('mode');
  return shape(await run(ctx, cfg, ({ userQuery }) => userQuery(text, { readOnly: true, values, maxRows: limit, timeoutMs: TIMEOUT_MS, database: db }), { timeoutMs: TIMEOUT_MS }));
}

export async function introspect(ctx, cfg, { database: dbName, name }) {
  if (dbName === undefined) return { databases: (await M.listDatabases(ctx, cfg)).map((d) => d.name) };
  const db = checkDbName(dbName);
  if (name !== undefined) {
    const t = await M.describeTable(ctx, cfg, db, name);
    return { fields: t.columns.map((c) => ({ name: c.name, type: c.type })) };
  }
  const o = await M.listObjects(ctx, cfg, db);
  return { objects: [...o.tables, ...o.views].slice(0, 1000).map((t) => ({ name: t.name, kind: t.kind })) };
}

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
export const reportExtract = (args, ctx) => guard(() => extract(ctx, ctx.instance.config, args));
export const reportIntrospect = (args, ctx) => guard(() => introspect(ctx, ctx.instance.config, args));
