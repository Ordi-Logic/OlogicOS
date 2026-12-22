// Analyse de plages IPv4 (CIDR, début-fin, IP unitaire). Module pur : aucune E/S.
// Représentation : liste d'intervalles [début, fin] triés et fusionnés (entiers non signés) ;
// jamais d'ensemble d'IP matérialisé (une /16 = 65 536 adresses reste O(#jetons)).
export const MAX_TARGETS = 65_536;
const MIN_PREFIX = 16;

export function ipToInt(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip ?? ''));
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    if (m[i].length > 1 && m[i][0] === '0') return null;
    const o = Number(m[i]);
    if (o > 255) return null;
    n = n * 256 + o;
  }
  return n;
}
export const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

const cidrOf = (b, l) => [ipToInt(b), ipToInt(b) + 2 ** (32 - l) - 1];
// Plages jamais scannables (mêmes que le connecteur `net`, qui reste l'autorité à l'exécution).
const FORBIDDEN = [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]].map(([b, l]) => cidrOf(b, l));
const PRIVATE = [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]].map(([b, l]) => cidrOf(b, l));
const overlaps = ([a, b], [c, d]) => a <= d && c <= b;
const within = ([a, b], [c, d]) => a >= c && b <= d;

/** Trie et fusionne des intervalles adjacents ou chevauchants. */
export function mergeIntervals(list) {
  const s = [...list].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** a − b (intervalles fusionnés). */
export function subtractIntervals(a, b) {
  const out = [];
  for (const [s, e] of a) {
    let cur = s;
    for (const [bs, be] of b) {
      if (be < cur || bs > e) continue;
      if (bs > cur) out.push([cur, bs - 1]);
      cur = be + 1;
      if (cur > e) break;
    }
    if (cur <= e) out.push([cur, e]);
  }
  return out;
}

export const countIntervals = (iv) => iv.reduce((n, [a, b]) => n + (b - a + 1), 0);
export const contains = (iv, n) => iv.some(([a, b]) => n >= a && n <= b);
export function* iterate(iv) { for (const [a, b] of iv) for (let n = a; n <= b; n++) yield intToIp(n); }

/** Un jeton → intervalle, ou lève { code }. */
function parseToken(tok, wide) {
  const bad = (code) => Object.assign(new Error(code), { code });
  let m;
  if ((m = /^([\d.]+)\/(\d{1,2})$/.exec(tok))) {
    const ip = ipToInt(m[1]); const len = Number(m[2]);
    if (ip === null || len > 32) throw bad('bad_format');
    if (len < MIN_PREFIX && !wide) throw bad('range_too_wide');
    const size = 2 ** (32 - len);
    const start = Math.floor(ip / size) * size;
    // /31 et /32 : toutes les adresses ; sinon on retire adresse réseau et broadcast.
    return len >= 31 ? [start, start + size - 1] : [start + 1, start + size - 2];
  }
  if ((m = /^([\d.]+)-([\d.]+)$/.exec(tok))) {
    const a = ipToInt(m[1]);
    const b = /^\d{1,3}$/.test(m[2]) ? (a === null || Number(m[2]) > 255 || (m[2].length > 1 && m[2][0] === '0') ? null : Math.floor(a / 256) * 256 + Number(m[2])) : ipToInt(m[2]);
    if (a === null || b === null) throw bad('bad_format');
    if (b < a) throw bad('bad_order');
    if (b - a + 1 > MAX_TARGETS && !wide) throw bad('range_too_wide');
    return [a, b];
  }
  const ip = ipToInt(tok);
  if (ip === null) throw bad('bad_format');
  return [ip, ip];
}

const tokens = (text) => String(text ?? '').split(/[\s,;]+/).filter(Boolean);

/**
 * Analyse une liste de plages. Retourne { ok, intervals, count, errors:[{token,code}] }.
 * Codes : bad_format | range_too_wide (> /16 ou > 65 536 adresses) | bad_order | forbidden_range | public_range | empty.
 * `exclusion: true` : jetons d'exclusion (aucune limite de largeur, plages interdites tolérées).
 */
export function parseRanges(text, { exclusion = false, allowPublic = false, allowLoopback = false } = {}) {
  const LOOP = cidrOf('127.0.0.0', 8);
  const forbidden = allowLoopback ? FORBIDDEN.filter((f) => f !== FORBIDDEN[1]) : FORBIDDEN;
  const priv = allowLoopback ? [...PRIVATE, LOOP] : PRIVATE;
  const errors = []; const ivs = [];
  const toks = tokens(text);
  if (toks.length > 200) return { ok: false, intervals: [], count: 0, errors: [{ token: '', code: 'range_too_wide' }] };
  for (const token of toks) {
    try {
      const iv = parseToken(token, exclusion);
      if (!exclusion) {
        if (forbidden.some((f) => overlaps(iv, f))) throw Object.assign(new Error('x'), { code: 'forbidden_range' });
        if (!allowPublic && !priv.some((p) => within(iv, p))) throw Object.assign(new Error('x'), { code: 'public_range' });
      }
      ivs.push(iv);
    } catch (e) { errors.push({ token: token.slice(0, 64), code: e.code ?? 'bad_format' }); }
  }
  const intervals = mergeIntervals(ivs);
  if (!exclusion && !toks.length) errors.push({ token: '', code: 'empty' });
  if (!exclusion && countIntervals(intervals) > MAX_TARGETS) errors.push({ token: '', code: 'range_too_wide' });
  return { ok: errors.length === 0, intervals, count: countIntervals(intervals), errors };
}

/**
 * Cibles effectives d'une configuration d'instance : plages − exclusions.
 * → { ok, intervals, count, excluded, errors }
 */
export function resolveTargets({ ipRanges, excludedIps }, opts = {}) {
  const inc = parseRanges(ipRanges, opts);
  const exc = parseRanges(excludedIps, { exclusion: true });
  const intervals = subtractIntervals(inc.intervals, exc.intervals);
  const count = countIntervals(intervals);
  const errors = [...inc.errors, ...exc.errors.map((e) => ({ ...e, token: `!${e.token}` }))];
  return { ok: errors.length === 0 && count > 0, intervals, count, excluded: countIntervals(inc.intervals) - count, errors: count === 0 && !errors.length ? [{ token: '', code: 'empty' }] : errors };
}
