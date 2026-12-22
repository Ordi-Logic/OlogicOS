// Validation des entrées : toute valeur qui part vers SQL Server est contrôlée ici avant usage.
// Les valeurs sont paramétrées ; seuls les identifiants DDL (impossibles à paramétrer) sont quotés, après résolution par catalogue.

export class SqlErr extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

export const SYSTEM_DBS = new Set(['master', 'model', 'msdb', 'tempdb']);
export const MAX_UI_ROWS = 1000;
export const MAX_MCP_ROWS = 50;
export const MAX_SQL_BYTES = 20_000;

const IDENT_RE = /^[\p{L}\p{N}_ @#$.\-]{1,128}$/u;
const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const bad = (what) => new SqlErr('invalid_input', `${what} invalide`);

export function checkIdent(name, what = 'identifiant') {
  if (typeof name !== 'string' || !IDENT_RE.test(name) || name !== name.trim()) throw bad(what);
  return name;
}
export const checkDbName = (name) => checkIdent(name, 'base');
export const checkSchema = (name) => checkIdent(name, 'schéma');

/** Quote un identifiant T-SQL (`]` doublé). Utilisé uniquement sur des noms déjà résolus par le catalogue. */
export const quoteIdent = (name) => `[${String(name).replaceAll(']', ']]')}]`;

/** Les bases système ne sont lisibles que par un admin ; jamais modifiables. */
export const canReadDb = (name, role) => !SYSTEM_DBS.has(String(name).toLowerCase()) || role === 'admin';

export function checkSpid(v) {
  const n = typeof v === 'string' && /^\d{1,5}$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n <= 50 || n > 32767) throw bad('spid'); // ≤ 50 : sessions système
  return n;
}
export function checkJobId(v) {
  if (typeof v !== 'string' || !GUID_RE.test(v)) throw bad('job');
  return v.toLowerCase();
}
export function clampInt(v, min, max, dflt) {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad('nombre');
  return Math.min(Math.max(Math.trunc(n), min), max);
}

/** Texte SQL exposable (événements, MCP) : littéraux masqués, espaces compactés, tronqué. */
export function redactSql(text, max = 2000) {
  if (typeof text !== 'string') return null;
  const s = text.replace(/N?'(?:[^']|'')*'/g, "'?'").replace(/\b0x[0-9a-fA-F]+\b/g, '0x?').replace(/\b\d{4,}\b/g, '?').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Message d'erreur Agent/SQL : retire ce qui ressemble à un secret avant exposition. */
export function safeMessage(text, max = 500) {
  if (typeof text !== 'string') return null;
  const s = text.replace(/(password|pwd)\s*=\s*[^;\s]+/gi, '$1=***').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
