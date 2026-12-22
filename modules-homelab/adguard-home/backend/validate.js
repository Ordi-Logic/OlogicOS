// Validation des entrées avant tout appel à AdGuard. Les entrées arrivent du navigateur, de MCP ou d'une autre instance.
import net from 'node:net';
import { AdgError } from './client.js';

const bad = () => new AdgError('invalid_input');
const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/;

/** Domaine normalisé (minuscules, sans point final). `wildcard` autorise un `*.` initial (réécritures). */
export function domain(v, { wildcard = false } = {}) {
  if (typeof v !== 'string') throw bad();
  let d = v.trim().toLowerCase().replace(/\.$/, '');
  let star = false;
  if (wildcard && d.startsWith('*.')) { star = true; d = d.slice(2); }
  if (!d || d.length > 253 - (star ? 2 : 0)) throw bad();
  const labels = d.split('.');
  if (!labels.every((l) => LABEL.test(l))) throw bad();
  return star ? `*.${d}` : d;
}

/** Réponse d'une réécriture : IPv4, IPv6, mot-clé `A`/`AAAA` ou nom (CNAME). */
export function answer(v) {
  if (typeof v !== 'string') throw bad();
  const a = v.trim();
  if (net.isIP(a)) return a;
  if (a === 'A' || a === 'AAAA') return a;
  return domain(a);
}

export const rewriteEntry = (b) => ({ domain: domain(b?.domain, { wildcard: true }), answer: answer(b?.answer) });

export const PAUSE_SECONDS = [60, 300, 900, 3600];
export const MCP_MAX_PAUSE_SEC = 86_400;

/** UI : activer, ou pause parmi une liste blanche. MCP : toute durée 1..86400 s, obligatoire pour désactiver. */
export function protection(body, { mcp = false } = {}) {
  if (typeof body?.enabled !== 'boolean') throw bad();
  const d = body.durationSec;
  if (body.enabled) return { enabled: true, durationMs: 0 };
  if (d === undefined || d === null) {
    if (mcp) throw bad(); // jamais de coupure illimitée par MCP
    return { enabled: false, durationMs: 0 };
  }
  if (!Number.isInteger(d)) throw bad();
  if (mcp ? d < 1 || d > MCP_MAX_PAUSE_SEC : !PAUSE_SECONDS.includes(d)) throw bad();
  return { enabled: false, durationMs: d * 1000 };
}

/** Règle personnalisée pour un domaine (le caractère `*` n'a pas de sens : `||d^` couvre déjà les sous-domaines). */
export const ruleFor = (d, kind) => {
  if (kind !== 'allow' && kind !== 'block') throw bad();
  const dom = domain(d);
  return { domain: dom, rule: kind === 'allow' ? `@@||${dom}^` : `||${dom}^`, opposite: kind === 'allow' ? `||${dom}^` : `@@||${dom}^` };
};

/** Règles utilisateur : lignes sans saut de ligne, bornées. */
export function userRules(rules) {
  if (!Array.isArray(rules) || rules.length > 1000) throw bad();
  let size = 0;
  for (const r of rules) {
    if (typeof r !== 'string' || r.length > 1000 || /[\r\n\0]/.test(r)) throw bad();
    size += r.length + 1;
  }
  if (size > 256 * 1024) throw bad();
  return rules;
}

export function filterUrl(v) {
  if (typeof v !== 'string' || v.length > 2048) throw bad();
  let u;
  try { u = new URL(v.trim()); } catch { throw bad(); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw bad();
  return u.href;
}
export function filterName(v) {
  if (typeof v !== 'string' || !v.trim() || v.length > 100 || /[\r\n\0]/.test(v)) throw bad();
  return v.trim();
}

export const QUERYLOG_STATUS = ['all', 'filtered', 'blocked', 'whitelisted', 'rewritten', 'safe_search', 'processed'];

/** Paramètres du journal : tout est borné ; rien n'est transmis tel quel. */
export function queryLogQuery(q = {}) {
  const status = q.status ?? 'all';
  if (!QUERYLOG_STATUS.includes(status)) throw bad();
  const limit = Math.min(Math.max(Number.parseInt(q.limit ?? 50, 10) || 50, 1), 200);
  const text = (s) => { if (s === undefined || s === '') return undefined; if (typeof s !== 'string' || s.length > 253 || /[\r\n\0]/.test(s)) throw bad(); return s.trim(); };
  const out = { status, limit, search: text(q.search), client: text(q.client) };
  if (q.olderThan !== undefined && q.olderThan !== '') {
    if (typeof q.olderThan !== 'string' || q.olderThan.length > 40 || Number.isNaN(Date.parse(q.olderThan))) throw bad();
    out.olderThan = q.olderThan;
  }
  return out;
}

export function serviceIds(ids) {
  if (!Array.isArray(ids) || ids.length > 300 || !ids.every((i) => typeof i === 'string' && /^[a-z0-9_-]{1,64}$/.test(i))) throw bad();
  return [...new Set(ids)];
}
