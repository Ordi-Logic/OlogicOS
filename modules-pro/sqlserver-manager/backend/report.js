// Extraction en LECTURE SEULE pour les rapports (outils MCP `internal`, appelés par un autre module via ctx.mcp).
// SQL Server n'a pas de transaction READ ONLY : analyse lexicale (SELECT/WITH seul) + transaction TOUJOURS annulée.
// Les identifiants sont prouvés par INFORMATION_SCHEMA puis quotés, les valeurs des filtres toujours paramétrées (@p…).
import { run } from './client.js';
import * as M from './maintenance.js';
import { SqlErr, SYSTEM_DBS, checkDbName, checkIdent, quoteIdent } from './validate.js';
import { checkReadOnly } from './tsql.js';

const TIMEOUT_MS = 15_000;
export const MAX_ROWS = 10_000;
const DEFAULT_ROWS = 5000;
const MAX_CELL = 2000;
const MAX_BYTES = 6 * 1024 * 1024;
const OPS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

const bad = (what) => new SqlErr('invalid_input', what);
const notSystem = (name) => { if (SYSTEM_DBS.has(checkDbName(name).toLowerCase())) throw new SqlErr('FORBIDDEN'); return name; };

/** Requête personnalisée : SELECT ou WITH seul, aucun mot-clé de modification ou d'exécution (cf. tsql.js#READ_FORBIDDEN). */
export const checkReportSql = (sql) => checkReadOnly(sql).text;

/** SELECT du constructeur visuel. `known` : noms de colonnes renvoyés par le catalogue (seuls identifiants acceptés). */
export function buildSelect({ schema, name, known, fields, whereFilters = [], periodField, period }) {
  const col = (f) => { if (!known.has(f)) throw bad('field'); return quoteIdent(f); };
  const select = fields?.length ? [...new Set(fields)].map(col).join(', ') : '*';
  const params = {}; const where = [];
  const bind = (v) => { const k = `p${Object.keys(params).length}`; params[k] = v; return `@${k}`; };
  for (const f of whereFilters) {
    const id = col(f.field);
    if (f.op === 'isNull') where.push(`${id} IS NULL`);
    else if (f.op === 'notNull') where.push(`${id} IS NOT NULL`);
    else if (f.op === 'contains') where.push(`CAST(${id} AS NVARCHAR(4000)) LIKE ${bind(`%${String(f.value).replace(/[\\%_[]/g, '\\$&')}%`)} ESCAPE '\\'`);
    else if (OPS[f.op]) where.push(`${id} ${OPS[f.op]} ${bind(f.value)}`);
    else throw bad('op');
  }
  if (periodField && period) {
    where.push(`${col(periodField)} >= ${bind({ type: 'datetime', value: new Date(period.from) })}`, `${col(periodField)} <= ${bind({ type: 'datetime', value: new Date(period.to) })}`);
  }
  return { text: `SELECT ${select} FROM ${quoteIdent(schema)}.${quoteIdent(name)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, params };
}

const COLUMNS = 'SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS [name], COLUMN_NAME AS [column], DATA_TYPE AS [type] FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @name ORDER BY ORDINAL_POSITION';
const OBJECTS = 'SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS [name], TABLE_TYPE AS [type] FROM INFORMATION_SCHEMA.TABLES ORDER BY TABLE_SCHEMA, TABLE_NAME';

async function describe(ctx, cfg, db, schema, name) {
  checkIdent(schema, 'schéma'); checkIdent(name, 'table');
  const r = await run(ctx, cfg, ({ query }) => query(COLUMNS, { schema, name }, { maxRows: 2000 }), { database: db });
  if (!r.rows.length) throw new SqlErr('NOT_FOUND');
  return { schema: r.rows[0].schema, name: r.rows[0].name, columns: r.rows.map((c) => ({ name: c.column, type: c.type })) };
}

const cell = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Buffer.isBuffer(v)) return `0x${v.subarray(0, 32).toString('hex')}`;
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
  const limit = Math.min(Math.max(Math.trunc(Number(maxRows) || DEFAULT_ROWS), 1), MAX_ROWS);
  notSystem(dbName);
  const custom = query.mode === 'sql' ? checkReportSql(query.sql) : null; // validation avant tout appel au serveur
  if (!custom && query.mode !== 'table') throw bad('mode');
  const db = notSystem(await M.resolveDatabase(ctx, cfg, dbName));
  let text = custom; let params = {};
  if (!custom) {
    const t = await describe(ctx, cfg, db, query.schema, query.name);
    ({ text, params } = buildSelect({ schema: t.schema, name: t.name, known: new Set(t.columns.map((c) => c.name)), fields, whereFilters: query.whereFilters, periodField: query.periodField, period }));
  }
  return shape(await run(ctx, cfg, ({ query: q }) => q(`SET LOCK_TIMEOUT 5000; SET NOCOUNT ON;\n${text}`, params, { rollback: true, maxRows: limit, timeoutMs: TIMEOUT_MS }), { database: db }));
}

export async function introspect(ctx, cfg, { database: dbName, schema, name }) {
  if (dbName === undefined) {
    const r = await run(ctx, cfg, ({ query }) => query('SELECT name FROM sys.databases WHERE state = 0 ORDER BY name', {}, { maxRows: 500 }));
    return { databases: r.rows.map((d) => d.name).filter((n) => !SYSTEM_DBS.has(String(n).toLowerCase())) };
  }
  notSystem(dbName);
  const db = notSystem(await M.resolveDatabase(ctx, cfg, dbName));
  if (name !== undefined) return { fields: (await describe(ctx, cfg, db, schema, name)).columns };
  const r = await run(ctx, cfg, ({ query }) => query(OBJECTS, {}, { maxRows: 1000 }), { database: db });
  return { objects: r.rows.map((o) => ({ schema: o.schema, name: o.name, kind: o.type === 'VIEW' ? 'view' : 'table' })) };
}

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
export const reportExtract = (args, ctx) => guard(() => extract(ctx, ctx.instance.config, args));
export const reportIntrospect = (args, ctx) => guard(() => introspect(ctx, ctx.instance.config, args));
