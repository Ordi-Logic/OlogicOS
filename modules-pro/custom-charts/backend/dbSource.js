// Séries alimentées par une base de données (PostgreSQL, MySQL/MariaDB, SQL Server, Oracle, MongoDB).
// Même contrat que le Report builder : outils MCP internes `<module>_report_extract` / `_report_introspect` (lecture seule),
// appelés via `ctx.mcp` (permission `mcp:invoke`). Aucun accès direct à une base ; aucune requête ne modifie quoi que ce soit.

export const DB_MODULES = {
  'postgres-manager': { tool: 'postgres_manager', engine: 'PostgreSQL', modes: ['table', 'sql'] },
  'mysql-manager': { tool: 'mysql_manager', engine: 'MySQL / MariaDB', modes: ['table', 'sql'] },
  'sqlserver-manager': { tool: 'sqlserver_manager', engine: 'SQL Server', modes: ['table', 'sql'] },
  'oracle-manager': { tool: 'oracle_manager', engine: 'Oracle', modes: ['table', 'sql'] },
  'mongodb-manager': { tool: 'mongodb_manager', engine: 'MongoDB', modes: ['find', 'aggregate'] },
};
export const isDbModule = (id) => Object.prototype.hasOwnProperty.call(DB_MODULES, id);

const FILTER_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'isNull', 'notNull'];
const ROWS = 5000;
const TIMEOUT_MS = 25_000;
const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 200;
const cache = new Map();

const err = (where) => Object.assign(new Error('invalid_input'), { code: 'invalid_input', statusCode: 400, where });
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const only = (o, keys, where) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw err(`${where}.${k}`); };
const text = (v, max, where, min = 1) => { if (typeof v !== 'string' || v.length < min || v.length > max) throw err(where); return v; };
const oneOf = (v, list, where) => { if (!list.includes(v)) throw err(where); return v; };
const jsonText = (v, kind, where) => {
  let p = v;
  if (typeof v === 'string') { try { p = JSON.parse(v); } catch { throw err(where); } }
  if (kind === 'array' ? !Array.isArray(p) : !isObj(p)) throw err(where);
  const t = JSON.stringify(p);
  if (t.length > 64 * 1024) throw err(where);
  return t;
};

function validateQuery(q, modes, w) {
  if (!isObj(q)) throw err(w);
  const mode = oneOf(q.mode, modes, `${w}.mode`);
  switch (mode) {
    case 'sql':
      only(q, ['mode', 'sql'], w);
      if (!/^\s*(\(|--|\/\*|select\b|with\b)/i.test(text(q.sql, 20_000, `${w}.sql`))) throw err(`${w}.sql`);
      return { mode, sql: q.sql };
    case 'table': {
      only(q, ['mode', 'schema', 'name', 'whereFilters'], w);
      const filters = q.whereFilters ?? [];
      if (!Array.isArray(filters) || filters.length > 20) throw err(`${w}.whereFilters`);
      const whereFilters = filters.map((f, k) => {
        const fw = `${w}.whereFilters[${k}]`;
        if (!isObj(f)) throw err(fw);
        only(f, ['field', 'op', 'value'], fw);
        const op = oneOf(f.op, FILTER_OPS, `${fw}.op`);
        const field = text(f.field, 255, `${fw}.field`);
        if (op === 'isNull' || op === 'notNull') return { field, op };
        const ok = (typeof f.value === 'string' && f.value.length <= 1000) || (typeof f.value === 'number' && Number.isFinite(f.value)) || typeof f.value === 'boolean';
        if (!ok) throw err(`${fw}.value`);
        return { field, op, value: f.value };
      });
      return { mode, ...(q.schema ? { schema: text(q.schema, 255, `${w}.schema`) } : {}), name: text(q.name, 255, `${w}.name`), whereFilters };
    }
    case 'find':
      only(q, ['mode', 'collection', 'filterJson'], w);
      return { mode, collection: text(q.collection, 255, `${w}.collection`), filterJson: jsonText(q.filterJson ?? {}, 'object', `${w}.filterJson`) };
    default: {
      only(q, ['mode', 'collection', 'aggregationPipeline'], w);
      const t = jsonText(q.aggregationPipeline, 'array', `${w}.aggregationPipeline`);
      if (/"\$(out|merge|where|function|accumulator)"\s*:/.test(t)) throw err(`${w}.aggregationPipeline`);
      return { mode: 'aggregate', collection: text(q.collection, 255, `${w}.collection`), aggregationPipeline: t };
    }
  }
}

/** `series.db` : { database, query, timeField, valueField? } — sans valueField, la série compte les lignes par intervalle. */
export function validateDb(moduleId, db, where = 'series.db') {
  if (!isObj(db)) throw err(where);
  only(db, ['database', 'query', 'timeField', 'valueField'], where);
  return {
    database: text(db.database, 255, `${where}.database`),
    query: validateQuery(db.query, DB_MODULES[moduleId].modes, `${where}.query`),
    timeField: text(db.timeField, 255, `${where}.timeField`),
    ...(db.valueField ? { valueField: text(db.valueField, 255, `${where}.valueField`) } : {}),
  };
}

async function callRO(ctx, tool, args, { modules, actor }) {
  if (!ctx.mcp) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
  const timer = new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })), TIMEOUT_MS).unref?.());
  const r = await Promise.race([ctx.mcp.callTool(tool, args, { actor, modules, readOnly: true, internal: true }), timer]);
  if (!r?.found) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
  if (r.isError) throw Object.assign(new Error('FAILED'), { code: /^[A-Za-z_]{1,40}$/.test(r.message ?? '') ? r.message : 'FAILED' });
  let v = r.value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { /* texte brut */ } }
  return v;
}

/** Schéma navigable (bases → tables/collections → champs) pour l'éditeur. */
export function introspect(ctx, moduleId, args, actor) {
  return callRO(ctx, `${DB_MODULES[moduleId].tool}_report_introspect`, args, { modules: [moduleId], actor });
}

/** Instances activées d'un module de base de données. */
export async function listDbInstances(ctx, moduleId, actor) {
  const v = await callRO(ctx, 'ologicos_list_instances', { moduleId }, { modules: ['*'], actor });
  return (Array.isArray(v) ? v : v?.instances ?? []).filter((x) => x.enabled !== false)
    .map((x) => ({ moduleId, engine: DB_MODULES[moduleId].engine, modes: DB_MODULES[moduleId].modes, instanceId: String(x.instanceId ?? x.id), name: x.name }));
}

/** Lignes de la série pour [from, to) (ms epoch) ; mises en cache 30 s (le tableau se rafraîchit toutes les 30 s par défaut). */
async function fetchRows(ctx, s, { from, to, actor }) {
  const q = s.db.query;
  const fields = q.mode === 'table' || q.mode === 'find' ? [...new Set([s.db.timeField, s.db.valueField].filter(Boolean))] : undefined;
  const key = JSON.stringify([s.moduleId, s.instanceId, s.db, Math.floor(from / 60_000), Math.floor(to / 60_000)]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.p;
  const withPeriod = q.mode === 'table' || q.mode === 'find';
  const p = callRO(ctx, `${DB_MODULES[s.moduleId].tool}_report_extract`, {
    instanceId: s.instanceId, database: s.db.database, maxRows: ROWS,
    query: withPeriod ? { ...q, periodField: s.db.timeField } : q,
    ...(fields ? { fields } : {}),
    ...(withPeriod ? { period: { from: new Date(from).toISOString(), to: new Date(to).toISOString() } } : {}),
  }, { modules: [s.moduleId], actor }).then((r) => { if (!Array.isArray(r?.rows)) throw Object.assign(new Error('FAILED'), { code: 'FAILED' }); return r.rows; });
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key));
  return p;
}

const toMs = (v) => {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v; // secondes ou millisecondes epoch
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isNaN(t) ? null : t; }
  return null;
};

/** Lignes → points alignés sur la grille commune (`{ start, n }`), agrégés par intervalle ; null si l'intervalle est vide. */
export function bucketRows(rows, { timeField, valueField }, agg, grid, bucketMs, end) {
  const acc = new Array(grid.n).fill(null);
  const cnt = new Array(grid.n).fill(0);
  const lastT = new Array(grid.n).fill(-Infinity);
  const mode = valueField ? agg : 'sum';
  for (const r of rows) {
    const t = toMs(r?.[timeField]);
    if (t === null || t < grid.start || t >= end) continue;
    const i = Math.floor((t - grid.start) / bucketMs);
    if (i < 0 || i >= grid.n) continue;
    const v = valueField ? Number(r[valueField]) : 1;
    if (!Number.isFinite(v) || (valueField && (r[valueField] === null || r[valueField] === ''))) continue;
    cnt[i] += 1;
    if (acc[i] === null) { acc[i] = v; lastT[i] = t; continue; }
    if (mode === 'sum') acc[i] += v;
    else if (mode === 'max') acc[i] = Math.max(acc[i], v);
    else if (mode === 'min') acc[i] = Math.min(acc[i], v);
    else if (mode === 'last') { if (t >= lastT[i]) { acc[i] = v; lastT[i] = t; } } else acc[i] += v; // avg : somme puis division
  }
  if (mode === 'avg') for (let i = 0; i < grid.n; i++) if (acc[i] !== null) acc[i] /= cnt[i];
  return acc;
}

/** Points d'une série « base de données ». Lève un code générique (jamais de message brut). */
export async function runDbSeries(ctx, s, grid, { bucketMs, end, actor }) {
  const rows = await fetchRows(ctx, s, { from: grid.start, to: end, actor });
  return bucketRows(rows, s.db, s.aggregation ?? 'avg', grid, bucketMs, end);
}
