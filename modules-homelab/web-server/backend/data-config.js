// Lecture/validation (pure, sans E/S) de la configuration « Modèles & données » et « API » d'un site.
// Les structures (bases attachées, endpoints) sont stockées en JSON dans des champs texte de l'instance.
import { parseWhere, inspectWhere, pinsColumn, IDENT_RE } from './where-dsl.js';
import { normalizeDb } from './db-access.js';
import { globToRegExp } from './config.js';

const ALIAS_RE = /^[A-Za-z][A-Za-z0-9_-]{0,30}$/;
const TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}(\.[A-Za-z_][A-Za-z0-9_]{0,63})?$/;
const PREFIX_RE = /^\/[a-z0-9][a-z0-9_-]{0,30}$/;
const SEG_RE = /^(?:[A-Za-z0-9_.~-]{1,64}|:[A-Za-z][A-Za-z0-9_]{0,30})$/;
const METHODS = { list: ['GET'], get: ['GET'], insert: ['POST'], update: ['PUT', 'PATCH'], delete: ['DELETE'] };
const bool = (v, d = false) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true');
const int = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };
export const RESERVED_API_PREFIXES = new Set(['/_ologicos']);

function json(v, fallback) {
  if (v === undefined || v === null || v === '') return { v: fallback };
  if (typeof v !== 'string') return { v };
  if (v.length > 200_000) return { err: true };
  try { return { v: JSON.parse(v) }; } catch { return { err: true }; }
}

/** Base attachée validée : { alias?, dbInstanceId, database?, tables[{name, columns[], key?}], maxRows, timeoutMs } ou `null` si invalide. */
export function readDb(raw, { needAlias }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = normalizeDb(raw);
  if (needAlias && !ALIAS_RE.test(d.alias)) return null;
  if (!d.dbInstanceId || d.dbInstanceId.length > 80) return null;
  if (d.database !== undefined && !/^[A-Za-z0-9_.$-]{1,128}$/.test(d.database)) return null;
  if (!d.tables.length || d.tables.length > 100) return null;
  for (const t of d.tables) {
    if (!TABLE_RE.test(t.name) || t.columns.length > 200 || t.columns.some((c) => !IDENT_RE.test(c))) return null;
    if (t.key !== undefined && !t.columns.includes(t.key)) return null;
  }
  return d;
}

function readEndpoint(e, db, seen) {
  if (!e || typeof e !== 'object') return null;
  const op = String(e.op ?? '');
  const method = String(e.method ?? '').toUpperCase();
  if (!METHODS[op]?.includes(method)) return null;
  const id = String(e.id ?? '');
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(id) || seen.ids.has(id)) return null;
  const path = String(e.path ?? '');
  if (!/^\/(?:[^/]+\/?)*$/.test(path) || path.length > 120) return null;
  const segs = path.split('/').filter(Boolean);
  if (!segs.length || segs.length > 8 || segs.some((s) => !SEG_RE.test(s))) return null;
  const vars = segs.filter((s) => s.startsWith(':')).map((s) => s.slice(1));
  if (new Set(vars).size !== vars.length) return null;
  const shape = `${method} ${segs.map((s) => (s.startsWith(':') ? ':' : s)).join('/')}`;
  if (seen.shapes.has(shape)) return null;
  const table = db.tables.find((t) => t.name === e.table);
  if (!table) return null;
  let ast = null;
  try { ast = parseWhere(e.where); } catch { return null; }
  if (ast) {
    const { cols, params } = inspectWhere(ast);
    if (cols.some((c) => !table.columns.includes(c))) return null;
    if (params.some((p) => p.startsWith('path.') && !vars.includes(p.slice(5)))) return null;
  }
  if (op === 'get' && !ast) return null;
  if ((op === 'update' || op === 'delete') && (!table.key || !pinsColumn(ast, table.key))) return null; // ≤ 1 ligne : la clé doit être épinglée
  const body = Array.isArray(e.body) ? e.body.map(String) : [];
  if ((op === 'insert' || op === 'update') && (!body.length || body.some((c) => !table.columns.includes(c)))) return null;
  if (op === 'update' && body.includes(table.key)) return null;
  const order = e.order ? String(e.order) : '';
  const fields = e.fields ? String(e.fields) : '';
  for (const f of [...(fields ? fields.split(',') : []), ...(order ? order.split(',') : [])]) { const c = f.trim().replace(/^[-+]/, ''); if (!table.columns.includes(c)) return null; }
  const defaults = e.defaults && typeof e.defaults === 'object' && !Array.isArray(e.defaults) ? Object.fromEntries(Object.entries(e.defaults).slice(0, 20).map(([k, v]) => [String(k), String(v)])) : {};
  seen.ids.add(id); seen.shapes.add(shape);
  return {
    id, method, op, path, segs, vars, table: table.name, where: e.where ? String(e.where) : '', fields, order, body, defaults,
    maxLimit: Math.min(int(e.maxLimit, db.maxRows, 1, db.maxRows), db.maxRows), summary: String(e.summary ?? '').slice(0, 200),
  };
}

/** Bases attachées + modèles (balises) + API. `errors` = codes génériques. */
export function readDataConfig(config = {}, { authRequired = false } = {}) {
  const errors = [];
  const out = {
    tplEnabled: bool(config.tplEnabled), tplRe: [], tplMaxBytes: int(config.tplMaxBytes, 1_048_576, 1024, 2_097_152), tplMaxTags: int(config.tplMaxTags, 20, 1, 20),
    dataDbs: [], apiEnabled: bool(config.apiEnabled), apiPrefix: String(config.apiPrefix || '/api').trim().toLowerCase(), apiDocs: bool(config.apiDocs),
    apiDb: null, apiEndpoints: [], apiRateLimitPerMin: int(config.apiRateLimitPerMin, 0, 0, 100000), apiBodyMaxBytes: int(config.apiBodyMaxBytes, 16384, 256, 65536),
  };
  out.tplRe = String(config.tplGlobs ?? '').split('\n').map((s) => s.trim()).filter(Boolean).map(globToRegExp);
  const dbs = json(config.dataDatabases, []);
  if (dbs.err || !Array.isArray(dbs.v) || dbs.v.length > 10) errors.push('DATA_DATABASES');
  else {
    const seen = new Set();
    for (const raw of dbs.v) {
      const d = readDb(raw, { needAlias: true });
      if (!d || seen.has(d.alias)) { errors.push('DATA_DATABASES'); break; }
      seen.add(d.alias); out.dataDbs.push(d);
    }
  }
  if (out.tplEnabled && !out.dataDbs.length && errors.length === 0) { /* balises sans base : seules les balises futures (non DB) fonctionneraient */ }
  if (out.apiEnabled) {
    if (!authRequired) errors.push('API_REQUIRES_AUTH');
    if (!PREFIX_RE.test(out.apiPrefix) || RESERVED_API_PREFIXES.has(out.apiPrefix)) errors.push('API_PREFIX');
    const raw = json(config.apiDatabase, null);
    out.apiDb = raw.err ? null : readDb(raw.v, { needAlias: false });
    if (!out.apiDb) errors.push('API_DATABASE');
    else {
      const eps = json(config.apiEndpoints, []);
      if (eps.err || !Array.isArray(eps.v) || eps.v.length > 100) errors.push('API_ENDPOINTS');
      else {
        const seen = { ids: new Set(), shapes: new Set() };
        for (const raw2 of eps.v) {
          const ep = readEndpoint(raw2, out.apiDb, seen);
          if (!ep) { errors.push('API_ENDPOINTS'); break; }
          out.apiEndpoints.push(ep);
        }
      }
    }
  }
  return { data: out, errors };
}

/** Le chemin (décodé, sans « / » initial) appartient-il à l'API du site ? */
export const inApi = (cfg, rel) => cfg.apiEnabled && (`/${rel}` === cfg.apiPrefix || `/${rel}`.startsWith(`${cfg.apiPrefix}/`));
