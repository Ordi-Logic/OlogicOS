// Validation des entrées : toute valeur qui part vers PostgreSQL est contrôlée ici avant usage.
// Les valeurs sont paramétrées ($1…) ; seuls les identifiants DDL (impossibles à paramétrer) sont quotés, après résolution par catalogue.
import { createHash } from 'node:crypto';

export class PgErr extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

export const TEMPLATE_DBS = new Set(['template0', 'template1']);
export const MAX_UI_ROWS = 500;
export const MAX_MCP_ROWS = 100;
export const MAX_SQL_BYTES = 20_000;
export const PAGE_SIZE = 100;

const DB_RE = /^[^\u0000-\u001f"\\]{1,63}$/;
const IDENT_RE = /^[^\u0000-\u001f]{1,63}$/;

const bad = (what) => new PgErr('invalid_input', `${what} invalide`);

export function checkDbName(name) {
  if (typeof name !== 'string' || !DB_RE.test(name) || name !== name.trim()) throw bad('base');
  return name;
}
export function checkIdent(name, what = 'identifiant') {
  if (typeof name !== 'string' || !IDENT_RE.test(name)) throw bad(what);
  return name;
}

/** Quote un identifiant PostgreSQL (`"` doublé). Utilisé uniquement sur des noms déjà résolus par le catalogue. */
export const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

/** Les bases templates ne sont jamais lisibles ; les autres le sont (le rôle PG reste la vraie barrière). */
export const canReadDb = (name) => !TEMPLATE_DBS.has(String(name).toLowerCase());

export function checkPid(v) {
  const n = typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n <= 0 || n > 2_147_483_647) throw bad('pid');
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
    .replace(/\$([\p{L}_][\p{L}\p{N}_]*)?\$[\s\S]*?\$\1\$/gu, "'?'")
    .replace(/(?:\b[eE])?'(?:[^']|'')*'/g, "'?'")
    .replace(/\b0x[0-9a-fA-F]+\b/g, '0x?')
    .replace(/\b\d{4,}\b/g, '?')
    .replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export const num = (v) => { if (v === null || v === undefined) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
