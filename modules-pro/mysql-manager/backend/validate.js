// Validation des entrées : toute valeur qui part vers MySQL / MariaDB est contrôlée ici avant usage.
// Les valeurs sont paramétrées (?) ; seuls les identifiants (impossibles à paramétrer) sont quotés, après résolution par information_schema.
import { createHash } from 'node:crypto';

export class MyErr extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

export const SYSTEM_DBS = ['information_schema', 'performance_schema', 'mysql', 'sys'];
export const MAX_UI_ROWS = 500;
export const MAX_MCP_ROWS = 100;
export const MAX_SQL_BYTES = 20_000;
export const PAGE_SIZE = 100;
export const LONG_QUERY_SEC = 5;

const NAME_RE = /^[^\u0000-\u001f`\\]{1,64}$/;
const bad = (what) => new MyErr('invalid_input', `${what} invalide`);

/** Nom de base / table : 1–64 caractères, ni contrôle, ni backtick, ni antislash. */
export function checkName(name, what = 'identifiant') {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name !== name.trim()) throw bad(what);
  return name;
}
export const checkDbName = (name) => checkName(name, 'base');

/** Quote un identifiant MySQL (backtick doublé). Uniquement sur des noms déjà résolus par information_schema. */
export const quoteIdent = (name) => `\`${String(name).replaceAll('`', '``')}\``;

export function checkThreadId(v) {
  const n = typeof v === 'string' && /^\d{1,18}$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n <= 0) throw bad('processId');
  return n;
}
export function clampInt(v, min, max, dflt) {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad('nombre');
  return Math.min(Math.max(Math.trunc(n), min), max);
}

export const hashSql = (sql) => createHash('sha256').update(String(sql)).digest('hex').slice(0, 12);

/** Texte SQL exposable (événements, MCP) : littéraux masqués, espaces compactés, tronqué. */
export function redactSql(text, max = 2000) {
  if (typeof text !== 'string') return null;
  const s = text
    .replace(/'(?:[^'\\]|\\[\s\S]|'')*'/g, "'?'")
    .replace(/"(?:[^"\\]|\\[\s\S]|"")*"/g, "'?'")
    .replace(/\b0x[0-9a-fA-F]+\b/g, '0x?')
    .replace(/\b\d{4,}\b/g, '?')
    .replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
