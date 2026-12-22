// Validation des entrées utilisateur : tout passe ici avant d'atteindre MongoDB.
// EJSON (bson, sérialisation pure) sert uniquement à revivre {"$oid"}, {"$date"}… ; aucun code exécuté.
import { EJSON } from 'bson';

const bad = (msg = 'invalid_input') => Object.assign(new Error(msg), { code: 'invalid_input' });
export const MAX_JSON_BYTES = 64 * 1024;
export const MAX_DEPTH = 20;
export const MAX_STAGES = 20;
export const SYSTEM_DBS = new Set(['admin', 'local', 'config']);
export const MAX_UI_LIMIT = 100;
export const MAX_MCP_LIMIT = 25;

const NAME_RE = /^[A-Za-z0-9_.-]{1,120}$/;
const FIELD_RE = /^[A-Za-z0-9_.]{1,120}$/;
const FORBIDDEN_KEYS = new Set(['$where', '$function', '$accumulator']);
const STAGES = new Set(['$match', '$project', '$group', '$sort', '$limit', '$skip', '$unwind', '$count', '$lookup', '$addFields', '$set', '$unset', '$facet', '$bucket', '$bucketAuto', '$sample', '$replaceRoot', '$replaceWith', '$sortByCount']);
const INDEX_OPTS = new Set(['unique', 'sparse', 'expireAfterSeconds', 'name', 'partialFilterExpression']);
const INDEX_TYPES = new Set([1, -1, 'text', '2dsphere', '2d', 'hashed']);
const KEEP = new Set(['find', 'aggregate', 'collection', 'getMore', '$db', 'update', 'delete', 'insert', 'count', 'distinct']);

export function checkDbName(n) { if (typeof n !== 'string' || !NAME_RE.test(n)) throw bad(); return n; }
export function checkCollName(n) { if (typeof n !== 'string' || !NAME_RE.test(n) || n.startsWith('system.')) throw bad(); return n; }
export function checkIndexName(n) { if (typeof n !== 'string' || !/^[A-Za-z0-9_.$-]{1,127}$/.test(n)) throw bad(); return n; }
export function canReadDb(db, role) { return !SYSTEM_DBS.has(db) || role === 'admin'; }

const isPlain = (v) => v !== null && typeof v === 'object' && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype);

/** Parcourt les objets simples (ignore ObjectId, Date…) : profondeur et opérateurs interdits. */
function scan(v, depth = 0) {
  if (depth > MAX_DEPTH) throw bad();
  if (!isPlain(v)) return;
  if (Array.isArray(v)) { for (const x of v) scan(x, depth + 1); return; }
  for (const [k, x] of Object.entries(v)) {
    if (FORBIDDEN_KEYS.has(k)) throw bad();
    scan(x, depth + 1);
  }
}

/** Texte JSON (ou objet reçu, ex. MCP) → valeur EJSON revivifiée et contrôlée. */
export function parseJson(input, { allow = 'object' } = {}) {
  let v;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > MAX_JSON_BYTES) throw bad();
    try { v = EJSON.parse(input, { relaxed: true }); } catch { throw bad(); }
  } else if (input && typeof input === 'object') {
    let txt;
    try { txt = JSON.stringify(input); } catch { throw bad(); }
    if (Buffer.byteLength(txt) > MAX_JSON_BYTES) throw bad();
    try { v = EJSON.parse(txt, { relaxed: true }); } catch { throw bad(); }
  } else throw bad();
  if (allow === 'array' ? !Array.isArray(v) : !isPlain(v) || Array.isArray(v)) throw bad();
  scan(v);
  return v;
}

export const optObject = (v) => (v === undefined || v === null || v === '' ? {} : parseJson(v));

export function checkSort(s) {
  const o = optObject(s);
  const out = {};
  for (const [k, d] of Object.entries(o)) {
    if (!FIELD_RE.test(k) || (d !== 1 && d !== -1)) throw bad();
    out[k] = d;
  }
  if (Object.keys(out).length > 8) throw bad();
  return out;
}

export function checkProjection(p) {
  const o = optObject(p);
  for (const [k, d] of Object.entries(o)) if (!FIELD_RE.test(k) || ![0, 1, true, false].includes(d)) throw bad();
  return o;
}

export function clampInt(v, min, max, dflt) {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isInteger(n)) throw bad();
  return Math.min(Math.max(n, min), max);
}

function checkStage(stage, depth) {
  if (!isPlain(stage) || Array.isArray(stage) || Object.keys(stage).length !== 1 || depth > 3) throw bad();
  const [op, body] = Object.entries(stage)[0];
  if (!STAGES.has(op)) throw bad();
  if (op === '$lookup') {
    const allowed = ['from', 'localField', 'foreignField', 'as', 'let', 'pipeline'];
    if (!isPlain(body) || Object.keys(body).some((k) => !allowed.includes(k)) || typeof body.from !== 'string') throw bad();
    checkCollName(body.from);
    if (body.pipeline !== undefined) checkPipeline(body.pipeline, depth + 1);
  }
  if (op === '$facet') {
    if (!isPlain(body)) throw bad();
    for (const sub of Object.values(body)) checkPipeline(sub, depth + 1);
  }
  if (op === '$limit' || op === '$skip' || op === '$sample') {
    const n = op === '$sample' ? body?.size : body;
    if (!Number.isInteger(n) || n < 0) throw bad();
  }
}

function checkPipeline(p, depth = 0) {
  if (!Array.isArray(p) || p.length > MAX_STAGES) throw bad();
  for (const st of p) checkStage(st, depth);
  return p;
}

/** Pipeline utilisateur : liste blanche d'étapes (donc ni $out ni $merge), `$limit` final imposé. */
export function buildPipeline(input, maxLimit) {
  const p = checkPipeline(parseJson(input, { allow: 'array' }));
  const last = p.at(-1);
  const capped = last && '$limit' in last && last.$limit <= maxLimit;
  return capped ? [...p] : [...p, { $limit: maxLimit }];
}

/** Spécification d'index : clés et options en liste blanche. */
export function buildIndex(body) {
  const keys = parseJson(body?.keys);
  const entries = Object.entries(keys);
  if (!entries.length || entries.length > 32) throw bad();
  for (const [k, d] of entries) if (!FIELD_RE.test(k) || !INDEX_TYPES.has(d)) throw bad();
  const options = { background: true };
  const given = body.options && typeof body.options === 'object' ? body.options : {};
  for (const [k, v] of Object.entries(given)) {
    if (!INDEX_OPTS.has(k)) throw bad();
    if (k === 'unique' || k === 'sparse') { if (typeof v !== 'boolean') throw bad(); options[k] = v; }
    else if (k === 'expireAfterSeconds') { if (!Number.isInteger(v) || v < 0 || v > 315_360_000) throw bad(); options[k] = v; }
    else if (k === 'name') options[k] = checkIndexName(v);
    else options[k] = parseJson(v);
  }
  return { keys, options };
}

export function checkOpid(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}:\d{1,12}$/.test(v)) return v;
  throw bad();
}

/** Masque les valeurs d'une commande (currentOp, profile) : on garde la forme, jamais le contenu des documents. */
export function redact(v, depth = 0) {
  if (depth > 4) return '…';
  if (Array.isArray(v)) return v.slice(0, 5).map((x) => redact(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v).slice(0, 20)) o[k] = KEEP.has(k) && typeof x === 'string' ? x : x !== null && typeof x === 'object' ? redact(x, depth + 1) : '?';
    return o;
  }
  return v === null || v === undefined ? v : '?';
}
