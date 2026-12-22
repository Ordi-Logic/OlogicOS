// Mini-langage de filtre `where` (balises <ol-data> et endpoints d'API) : un seul format pour PostgreSQL, MySQL, SQL Server et MongoDB.
// Aucune chaîne de l'utilisateur n'est jamais concaténée : colonnes validées (regex + liste blanche), valeurs toujours liées.
// Grammaire : expr = or ; or = and (OR and)* ; and = not (AND not)* ; not = NOT not | '(' expr ')' | cond
//             cond = col op val | col [NOT] IN (val, …) | col [NOT] LIKE val | col IS [NOT] NULL ; val = 'texte' | 12.5 | true | false | null | :param

export class DslError extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

export const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const PARAM_RE = /^(q\.[A-Za-z_][A-Za-z0-9_-]{0,40}|path\.[A-Za-z0-9_]{1,40}|user)$/;
const MAX_NODES = 50;
const MAX_DEPTH = 8;
const MAX_IN = 50;
const MAX_STR = 200;
const KEYWORDS = new Set(['AND', 'OR', 'NOT', 'IN', 'LIKE', 'IS', 'NULL', 'TRUE', 'FALSE']);
const CMP = new Set(['=', '!=', '<>', '<', '<=', '>', '>=']);

function tokenize(src) {
  if (typeof src !== 'string' || src.length > 1000) throw new DslError('WHERE_INVALID', 'filtre trop long');
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "'") {
      let j = i + 1; let s = '';
      for (;;) {
        if (j >= src.length) throw new DslError('WHERE_INVALID', 'chaîne non terminée');
        if (src[j] === "'") { if (src[j + 1] === "'") { s += "'"; j += 2; continue; } break; }
        s += src[j++];
      }
      if (s.length > MAX_STR) throw new DslError('WHERE_INVALID', 'chaîne trop longue');
      out.push({ t: 'lit', v: s }); i = j + 1; continue;
    }
    let m;
    if ((m = /^-?\d+(?:\.\d+)?/.exec(src.slice(i))) && (m[0].length < 25)) { out.push({ t: 'lit', v: Number(m[0]) }); i += m[0].length; continue; }
    if (ch === ':') {
      m = /^:([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)?)/.exec(src.slice(i));
      if (!m || !PARAM_RE.test(m[1])) throw new DslError('WHERE_INVALID', 'paramètre inconnu');
      out.push({ t: 'param', v: m[1] }); i += m[0].length; continue;
    }
    if ((m = /^(<=|>=|<>|!=|=|<|>)/.exec(src.slice(i)))) { out.push({ t: 'op', v: m[1] }); i += m[1].length; continue; }
    if (ch === '(' || ch === ')' || ch === ',') { out.push({ t: ch }); i++; continue; }
    if ((m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i)))) {
      const up = m[0].toUpperCase();
      if (KEYWORDS.has(up)) {
        if (up === 'TRUE' || up === 'FALSE') out.push({ t: 'lit', v: up === 'TRUE' });
        else if (up === 'NULL') out.push({ t: 'null' });
        else out.push({ t: 'kw', v: up });
      } else {
        if (!IDENT_RE.test(m[0])) throw new DslError('WHERE_INVALID', 'identifiant invalide');
        out.push({ t: 'col', v: m[0] });
      }
      i += m[0].length; continue;
    }
    throw new DslError('WHERE_INVALID', 'caractère non autorisé');
  }
  return out;
}

/** Analyse un filtre → AST. Chaîne vide → null. */
export function parseWhere(src) {
  if (src === undefined || src === null || String(src).trim() === '') return null;
  const toks = tokenize(String(src));
  let p = 0; let nodes = 0;
  const peek = () => toks[p];
  const kw = (v) => peek()?.t === 'kw' && peek().v === v;
  const node = (n) => { if (++nodes > MAX_NODES) throw new DslError('WHERE_INVALID', 'filtre trop complexe'); return n; };
  const value = () => {
    const t = toks[p++];
    if (!t) throw new DslError('WHERE_INVALID', 'valeur attendue');
    if (t.t === 'lit') return node({ lit: t.v });
    if (t.t === 'null') return node({ lit: null });
    if (t.t === 'param') return node({ param: t.v });
    throw new DslError('WHERE_INVALID', 'valeur attendue');
  };
  function orExpr(d) {
    if (d > MAX_DEPTH) throw new DslError('WHERE_INVALID', 'filtre trop imbriqué');
    let l = andExpr(d);
    while (kw('OR')) { p++; l = node({ op: 'or', l, r: andExpr(d) }); }
    return l;
  }
  function andExpr(d) {
    let l = notExpr(d);
    while (kw('AND')) { p++; l = node({ op: 'and', l, r: notExpr(d) }); }
    return l;
  }
  function notExpr(d) {
    if (kw('NOT')) { p++; return node({ op: 'not', e: notExpr(d + 1) }); }
    if (peek()?.t === '(') { p++; const e = orExpr(d + 1); if (toks[p++]?.t !== ')') throw new DslError('WHERE_INVALID', '")" attendue'); return e; }
    return cond();
  }
  function cond() {
    const c = toks[p++];
    if (c?.t !== 'col') throw new DslError('WHERE_INVALID', 'colonne attendue');
    const t = peek();
    if (t?.t === 'op') { p++; if (!CMP.has(t.v)) throw new DslError('WHERE_INVALID', 'opérateur invalide'); return node({ op: 'cmp', col: c.v, cmp: t.v === '<>' ? '!=' : t.v, val: value() }); }
    let neg = false;
    if (kw('NOT')) { p++; neg = true; }
    if (kw('IN')) {
      p++;
      if (toks[p++]?.t !== '(') throw new DslError('WHERE_INVALID', '"(" attendue');
      const vals = [value()];
      while (peek()?.t === ',') { p++; vals.push(value()); if (vals.length > MAX_IN) throw new DslError('WHERE_INVALID', 'liste IN trop longue'); }
      if (toks[p++]?.t !== ')') throw new DslError('WHERE_INVALID', '")" attendue');
      return node({ op: 'in', col: c.v, vals, neg });
    }
    if (kw('LIKE')) { p++; return node({ op: 'like', col: c.v, val: value(), neg }); }
    if (!neg && kw('IS')) {
      p++; let n = false;
      if (kw('NOT')) { p++; n = true; }
      if (toks[p++]?.t !== 'null') throw new DslError('WHERE_INVALID', 'NULL attendu');
      return node({ op: 'null', col: c.v, neg: n });
    }
    throw new DslError('WHERE_INVALID', 'condition invalide');
  }
  const ast = orExpr(0);
  if (p < toks.length) throw new DslError('WHERE_INVALID', 'fin de filtre inattendue');
  return ast;
}

/** Colonnes, paramètres référencés (pour la validation à l'enregistrement et la génération OpenAPI). */
export function inspectWhere(ast) {
  const cols = new Set(); const params = new Set();
  const val = (v) => { if (v.param) params.add(v.param); };
  (function walk(n) {
    if (!n) return;
    if (n.op === 'and' || n.op === 'or') { walk(n.l); walk(n.r); } else if (n.op === 'not') walk(n.e);
    else { cols.add(n.col); if (n.op === 'in') n.vals.forEach(val); else if (n.val) val(n.val); }
  })(ast);
  return { cols: [...cols], params: [...params] };
}

/** Le filtre impose-t-il `col = <valeur>` à tout résultat ? (conjonction de premier niveau) — garantit qu'un UPDATE/DELETE vise ≤ 1 ligne par clé. */
export function pinsColumn(ast, col) {
  if (!ast) return false;
  if (ast.op === 'cmp') return ast.col === col && ast.cmp === '=' && ast.val.lit !== null;
  if (ast.op === 'and') return pinsColumn(ast.l, col) || pinsColumn(ast.r, col);
  return false;
}

function bind(v, resolve) {
  if (v.lit !== undefined) return v.lit;
  const r = resolve(v.param);
  if (r === undefined || r === null) throw new DslError('PARAM_MISSING', 'paramètre manquant');
  if (typeof r === 'string' && r.length > MAX_STR) throw new DslError('PARAM_INVALID', 'paramètre trop long');
  return r;
}

const SQL = {
  postgres: { q: (s) => `"${s}"`, ph: (i) => `$${i}`, like: 'LIKE' },
  mysql: { q: (s) => `\`${s}\``, ph: () => '?', like: 'LIKE' },
  mssql: { q: (s) => `[${s}]`, ph: (i) => `@p${i}`, like: 'LIKE' },
};

/** Compile en SQL paramétré : { text, values (tableau, ou objet { p1: … } pour mssql) }. `colOk(col)` rejette toute colonne hors liste. */
export function compileSql(ast, { engine, colOk, resolve, values = [] }) {
  const d = SQL[engine];
  if (!d) throw new DslError('ENGINE_UNSUPPORTED');
  const add = (v) => { values.push(v); return d.ph(values.length); };
  const col = (c) => { if (!colOk(c)) throw new DslError('COLUMN_FORBIDDEN', 'colonne non autorisée'); return d.q(c); };
  const lit = (v) => (v.lit === null ? 'NULL' : add(bind(v, resolve)));
  const walk = (n) => {
    switch (n.op) {
      case 'and': return `(${walk(n.l)} AND ${walk(n.r)})`;
      case 'or': return `(${walk(n.l)} OR ${walk(n.r)})`;
      case 'not': return `(NOT ${walk(n.e)})`;
      case 'cmp': {
        if (n.val.lit === null) { if (n.cmp === '=') return `${col(n.col)} IS NULL`; if (n.cmp === '!=') return `${col(n.col)} IS NOT NULL`; throw new DslError('WHERE_INVALID', 'comparaison avec NULL'); }
        return `${col(n.col)} ${n.cmp === '!=' ? '<>' : n.cmp} ${add(bind(n.val, resolve))}`;
      }
      case 'in': return `${col(n.col)} ${n.neg ? 'NOT IN' : 'IN'} (${n.vals.map((v) => lit(v)).join(', ')})`;
      case 'like': return `${col(n.col)} ${n.neg ? 'NOT LIKE' : 'LIKE'} ${add(String(bind(n.val, resolve)))}`;
      case 'null': return `${col(n.col)} IS ${n.neg ? 'NOT ' : ''}NULL`;
      default: throw new DslError('WHERE_INVALID');
    }
  };
  const text = ast ? walk(ast) : '';
  return { text, values };
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const likeToRegex = (p) => `^${[...String(p)].map((c) => (c === '%' ? '.*' : c === '_' ? '.' : escRe(c))).join('')}$`;
const numeric = (v) => (typeof v === 'string' && /^-?\d{1,15}(\.\d{1,10})?$/.test(v) ? Number(v) : undefined);

/** Compile en filtre MongoDB (jamais d'opérateur fourni par l'utilisateur : `$where`, `$expr`… impossibles). */
export function compileMongo(ast, { colOk, resolve }) {
  const col = (c) => { if (!colOk(c)) throw new DslError('COLUMN_FORBIDDEN', 'colonne non autorisée'); return c; };
  const eqs = (v) => { const n = numeric(v); return n === undefined ? [v] : [v, n]; };
  const walk = (n) => {
    switch (n.op) {
      case 'and': return { $and: [walk(n.l), walk(n.r)] };
      case 'or': return { $or: [walk(n.l), walk(n.r)] };
      case 'not': return { $nor: [walk(n.e)] };
      case 'cmp': {
        const c = col(n.col);
        if (n.val.lit === null) return n.cmp === '=' ? { [c]: null } : n.cmp === '!=' ? { [c]: { $ne: null } } : (() => { throw new DslError('WHERE_INVALID', 'comparaison avec NULL'); })();
        const v = bind(n.val, resolve);
        if (n.cmp === '=') return { [c]: { $in: eqs(v) } };
        if (n.cmp === '!=') return { [c]: { $nin: eqs(v) } };
        const op = { '<': '$lt', '<=': '$lte', '>': '$gt', '>=': '$gte' }[n.cmp];
        return { [c]: { [op]: numeric(v) ?? v } };
      }
      case 'in': {
        const vals = n.vals.flatMap((x) => (x.lit === null ? [null] : eqs(bind(x, resolve))));
        return { [col(n.col)]: n.neg ? { $nin: vals } : { $in: vals } };
      }
      case 'like': { const re = { $regex: likeToRegex(bind(n.val, resolve)) }; return { [col(n.col)]: n.neg ? { $not: new RegExp(re.$regex) } : re }; }
      case 'null': return { [col(n.col)]: n.neg ? { $ne: null } : null };
      default: throw new DslError('WHERE_INVALID');
    }
  };
  return ast ? walk(ast) : {};
}
