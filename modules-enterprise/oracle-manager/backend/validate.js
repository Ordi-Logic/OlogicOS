// Validation des entrées : toute valeur qui part vers Oracle est contrôlée ici avant usage.
// Les valeurs sont liées (:nom) ; seuls les identifiants (impossibles à lier) sont quotés, après résolution par le catalogue.

export class OraErr extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

export const SYSTEM_SCHEMAS = new Set(['SYS', 'SYSTEM', 'SYSBACKUP', 'SYSDG', 'SYSKM', 'SYSRAC', 'AUDSYS', 'OUTLN', 'DBSNMP', 'XDB', 'WMSYS', 'CTXSYS', 'MDSYS', 'ORDSYS', 'ORDDATA', 'ORDPLUGINS', 'SI_INFORMTN_SCHEMA', 'LBACSYS', 'DVSYS', 'DVF', 'GSMADMIN_INTERNAL', 'OJVMSYS', 'APPQOSSYS', 'REMOTE_SCHEDULER_AGENT', 'ORACLE_OCM', 'GGSYS', 'DIP', 'ANONYMOUS', 'XS$NULL', 'PUBLIC']);
export const MAX_UI_ROWS = 1000;
export const MAX_MCP_ROWS = 50;
export const MAX_SQL_BYTES = 20_000;

const IDENT_RE = /^[\p{L}\p{N}_$#.\- ]{1,128}$/u;
const bad = (what) => new OraErr('invalid_input', `${what} invalide`);

export function checkIdent(name, what = 'identifiant') {
  if (typeof name !== 'string' || !IDENT_RE.test(name) || name !== name.trim()) throw bad(what);
  return name;
}

/** Quote un identifiant Oracle (`"` doublé). Utilisé uniquement sur des noms déjà résolus par le catalogue. */
export const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

/** Les schémas système ne sont lisibles que par un admin ; jamais modifiables. */
export const canReadSchema = (name, role) => !SYSTEM_SCHEMAS.has(String(name).toUpperCase()) || role === 'admin';

export function checkSid(v) {
  const n = typeof v === 'string' && /^\d{1,6}$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n < 1 || n > 999_999) throw bad('sid');
  return n;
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
  const s = text.replace(/[nN]?'(?:[^']|'')*'/g, "'?'").replace(/\b0x[0-9a-fA-F]+\b/g, '0x?').replace(/\b\d{4,}\b/g, '?').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
