// Extraction en LECTURE SEULE pour les rapports (outils MCP `internal`, appelés par un autre module via ctx.mcp).
// Garantie portée par le moteur (transaction READ ONLY du connecteur) + analyse lexicale (SELECT/WITH seul).
// Les identifiants sont prouvés par le catalogue (all_tab_columns) puis quotés, les valeurs des filtres toujours liées (:p…).
// « base » = le service Oracle de l'instance (une connexion = une base) ; « schéma » = propriétaire (owner) des objets.
import { run } from './client.js';
import { OraErr, SYSTEM_SCHEMAS, checkIdent, quoteIdent } from './validate.js';
import { checkReadOnly } from './sql.js';

const TIMEOUT_MS = 15_000;
export const MAX_ROWS = 10_000;
const DEFAULT_ROWS = 5000;
const MAX_CELL = 2000;
const MAX_BYTES = 6 * 1024 * 1024;
const OPS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

const bad = (what) => new OraErr('invalid_input', what);
export const checkReportSql = (sql) => checkReadOnly(sql).text;
const serviceOf = (cfg) => String(cfg.serviceName || cfg.sid || '');

/** SELECT du constructeur visuel. `known` : noms de colonnes renvoyés par le catalogue (seuls identifiants acceptés). */
export function buildSelect({ schema, name, known, fields, whereFilters = [], periodField, period }) {
  const col = (f) => { if (!known.has(f)) throw bad('field'); return quoteIdent(f); };
  const select = fields?.length ? [...new Set(fields)].map(col).join(', ') : '*';
  const binds = {}; const where = [];
  const bind = (v) => { const k = `p${Object.keys(binds).length}`; binds[k] = v; return `:${k}`; };
  for (const f of whereFilters) {
    const id = col(f.field);
    if (f.op === 'isNull') where.push(`${id} IS NULL`);
    else if (f.op === 'notNull') where.push(`${id} IS NOT NULL`);
    else if (f.op === 'contains') where.push(`UPPER(TO_CHAR(${id})) LIKE UPPER(${bind(`%${String(f.value).replace(/[\\%_]/g, '\\$&')}%`)}) ESCAPE '\\'`);
    else if (OPS[f.op]) where.push(`${id} ${OPS[f.op]} ${bind(f.value)}`);
    else throw bad('op');
  }
  if (periodField && period) {
    where.push(`${col(periodField)} >= ${bind(new Date(period.from))}`, `${col(periodField)} <= ${bind(new Date(period.to))}`);
  }
  return { text: `SELECT ${select} FROM ${quoteIdent(schema)}.${quoteIdent(name)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, binds };
}

const COLUMNS = 'SELECT owner AS OWNER, table_name AS NAME, column_name AS COL, data_type AS TYPE FROM all_tab_columns WHERE owner = :schema AND table_name = :name ORDER BY column_id';
const OBJECTS = `SELECT owner AS OWNER, table_name AS NAME, 'TABLE' AS KIND FROM all_tables UNION ALL SELECT owner, view_name, 'VIEW' FROM all_views ORDER BY 1, 2`;

async function describe(ctx, cfg, schema, name) {
  checkIdent(schema, 'schéma'); checkIdent(name, 'table');
  const r = await run(ctx, cfg, ({ query }) => query(COLUMNS, { schema, name }, { maxRows: 2000 }));
  if (!r.rows.length) throw new OraErr('NOT_FOUND');
  return { schema: r.rows[0].OWNER, name: r.rows[0].NAME, columns: r.rows.map((c) => ({ name: c.COL, type: c.TYPE })) };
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

const notSystem = (s) => { if (SYSTEM_SCHEMAS.has(String(s).toUpperCase())) throw new OraErr('FORBIDDEN'); return s; };

export async function extract(ctx, cfg, { database, query, fields, period, maxRows }) {
  const limit = Math.min(Math.max(Math.trunc(Number(maxRows) || DEFAULT_ROWS), 1), MAX_ROWS);
  if (database !== serviceOf(cfg)) throw new OraErr('NOT_FOUND');
  const custom = query.mode === 'sql' ? checkReportSql(query.sql) : null; // validation avant tout appel au serveur
  if (!custom && query.mode !== 'table') throw bad('mode');
  let text = custom; let binds = {};
  if (!custom) {
    const t = await describe(ctx, cfg, notSystem(query.schema), query.name);
    ({ text, binds } = buildSelect({ schema: t.schema, name: t.name, known: new Set(t.columns.map((c) => c.name)), fields, whereFilters: query.whereFilters, periodField: query.periodField, period }));
  }
  return shape(await run(ctx, cfg, ({ userQuery }) => userQuery(text, { readOnly: true, maxRows: limit, timeoutMs: TIMEOUT_MS, binds })));
}

export async function introspect(ctx, cfg, { database, schema, name }) {
  if (database === undefined) return { databases: [serviceOf(cfg)] };
  if (database !== serviceOf(cfg)) throw new OraErr('NOT_FOUND');
  if (name !== undefined) return { fields: (await describe(ctx, cfg, notSystem(schema), name)).columns };
  const r = await run(ctx, cfg, ({ query }) => query(OBJECTS, [], { maxRows: 2000 }));
  return { objects: r.rows.filter((o) => !SYSTEM_SCHEMAS.has(String(o.OWNER).toUpperCase())).map((o) => ({ schema: o.OWNER, name: o.NAME, kind: o.KIND === 'VIEW' ? 'view' : 'table' })) };
}

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
export const reportExtract = (args, ctx) => guard(() => extract(ctx, ctx.instance.config, args));
export const reportIntrospect = (args, ctx) => guard(() => introspect(ctx, ctx.instance.config, args));
