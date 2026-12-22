// Construit une requête (SELECT / INSERT / UPDATE / DELETE) à partir d'un « accès table » validé par liste blanche.
// Retourne un plan neutre exécuté par db-access.js : { kind: 'sql', engine, text, values } ou { kind: 'mongo', op, collection, … }.
import { DslError, IDENT_RE, parseWhere, compileSql, compileMongo } from './where-dsl.js';

export const MAX_OFFSET = 100_000;
const TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}(\.[A-Za-z_][A-Za-z0-9_]{0,63})?$/;
const Q = { postgres: (s) => `"${s}"`, mysql: (s) => `\`${s}\``, mssql: (s) => `[${s}]` };

const int = (v, name, { min = 0, max }) => {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : NaN);
  if (!Number.isInteger(n) || n < min || n > max) throw new DslError('PARAM_INVALID', `${name} invalide`);
  return n;
};

/** Table autorisée : { name, columns[], key? } dans `allowed` (liste blanche du site). */
export function findTable(allowed, name) {
  if (typeof name !== 'string' || !TABLE_RE.test(name)) throw new DslError('TABLE_FORBIDDEN', 'table invalide');
  const t = (allowed ?? []).find((x) => x.name === name);
  if (!t || !Array.isArray(t.columns) || !t.columns.length) throw new DslError('TABLE_FORBIDDEN', 'table non autorisée');
  return t;
}

function fieldsOf(table, fields) {
  const cols = table.columns;
  if (fields === undefined || fields === null || fields === '') return [...cols];
  const list = (Array.isArray(fields) ? fields : String(fields).split(',')).map((x) => String(x).trim()).filter(Boolean);
  if (!list.length || list.length > 100) throw new DslError('COLUMN_FORBIDDEN', 'colonnes invalides');
  for (const f of list) if (!IDENT_RE.test(f) || !cols.includes(f)) throw new DslError('COLUMN_FORBIDDEN', 'colonne non autorisée');
  return [...new Set(list)];
}

function orderOf(table, order) {
  const out = [];
  const list = Array.isArray(order) ? order : String(order ?? '').split(',');
  for (let raw of list) {
    raw = String(raw).trim(); if (!raw) continue;
    const desc = raw.startsWith('-'); const c = desc || raw.startsWith('+') ? raw.slice(1) : raw;
    if (!IDENT_RE.test(c) || !table.columns.includes(c)) throw new DslError('COLUMN_FORBIDDEN', 'colonne de tri non autorisée');
    out.push({ col: c, desc });
  }
  if (out.length > 5) throw new DslError('COLUMN_FORBIDDEN', 'trop de colonnes de tri');
  return out;
}

/**
 * SELECT paginé. opts : { engine, table (entrée de liste blanche), fields, where, order, offset, limit, one, maxRows, resolve }.
 * `offset` = rang du premier enregistrement (0 = le premier) : offset 100 + limit 20 → enregistrements 100 à 119.
 */
export function buildSelect({ engine, table, fields, where, order, offset, limit, one = false, maxRows = 1000, resolve = () => undefined }) {
  const cols = fieldsOf(table, fields);
  const colOk = (c) => table.columns.includes(c);
  const ast = typeof where === 'object' && where !== null ? where : parseWhere(where);
  const lim = one ? 1 : Math.min(int(limit ?? Math.min(maxRows, 100), 'limit', { min: 1, max: maxRows }), maxRows);
  const off = int(offset ?? 0, 'offset', { max: MAX_OFFSET });
  let ord = orderOf(table, order);
  if (!ord.length && table.key && table.columns.includes(table.key)) ord = [{ col: table.key, desc: false }];
  if (engine === 'mongodb') {
    return {
      kind: 'mongo', op: 'find', collection: table.name, filter: compileMongo(ast, { colOk, resolve }),
      projection: Object.fromEntries(cols.map((c) => [c, 1])), sort: Object.fromEntries(ord.map((o) => [o.col, o.desc ? -1 : 1])), skip: off, limit: lim,
    };
  }
  if (!Q[engine]) throw new DslError('ENGINE_UNSUPPORTED', 'moteur non pris en charge');
  const q = Q[engine];
  const tbl = table.name.split('.').map(q).join('.');
  const { text: w, values } = compileSql(ast, { engine, colOk, resolve });
  let text = `SELECT ${cols.map(q).join(', ')} FROM ${tbl}${w ? ` WHERE ${w}` : ''}`;
  if (engine === 'mssql') {
    if (!ord.length) ord = [{ col: cols[0], desc: false }];
    text += ` ORDER BY ${ord.map((o) => `${q(o.col)}${o.desc ? ' DESC' : ''}`).join(', ')} OFFSET ${off} ROWS FETCH NEXT ${lim} ROWS ONLY`;
  } else {
    if (ord.length) text += ` ORDER BY ${ord.map((o) => `${q(o.col)}${o.desc ? ' DESC' : ''}`).join(', ')}`;
    text += ` LIMIT ${lim}${off ? ` OFFSET ${off}` : ''}`;
  }
  return { kind: 'sql', engine, text, values: engine === 'mssql' ? Object.fromEntries(values.map((v, i) => [`p${i + 1}`, v])) : values, maxRows: lim };
}

/** Valeurs d'écriture : seules les colonnes de la liste blanche, jamais une valeur objet/tableau. */
function writeValues(table, data, allowedFields) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DslError('BODY_INVALID', 'corps invalide');
  const entries = Object.entries(data);
  if (!entries.length) throw new DslError('BODY_INVALID', 'corps vide');
  for (const [k, v] of entries) {
    if (!IDENT_RE.test(k) || !table.columns.includes(k) || (allowedFields && !allowedFields.includes(k))) throw new DslError('BODY_INVALID', 'champ non autorisé');
    if (v !== null && typeof v === 'object') throw new DslError('BODY_INVALID', 'valeur invalide');
  }
  return entries;
}

/** INSERT / UPDATE / DELETE. L'appelant garantit (config) que update/delete épinglent la clé (`pinsColumn`) : ≤ 1 ligne. */
export function buildWrite({ engine, op, table, data, where, writable, resolve = () => undefined }) {
  const colOk = (c) => table.columns.includes(c);
  const ast = typeof where === 'object' && where !== null ? where : parseWhere(where);
  if (op !== 'insert' && !ast) throw new DslError('WHERE_INVALID', 'filtre obligatoire');
  const entries = op === 'delete' ? [] : writeValues(table, data, writable);
  if (engine === 'mongodb') {
    const filter = ast ? compileMongo(ast, { colOk, resolve }) : {};
    if (op === 'insert') return { kind: 'mongo', op: 'insertOne', collection: table.name, doc: Object.fromEntries(entries) };
    if (op === 'update') return { kind: 'mongo', op: 'updateOne', collection: table.name, filter, set: Object.fromEntries(entries) };
    return { kind: 'mongo', op: 'deleteOne', collection: table.name, filter };
  }
  if (!Q[engine]) throw new DslError('ENGINE_UNSUPPORTED', 'moteur non pris en charge');
  const q = Q[engine];
  const tbl = table.name.split('.').map(q).join('.');
  const values = [];
  const ph = (v) => { values.push(v); return engine === 'postgres' ? `$${values.length}` : engine === 'mysql' ? '?' : `@p${values.length}`; };
  const ret = table.columns.map((c) => q(c)).join(', ');
  let text;
  if (op === 'insert') {
    const names = entries.map(([k]) => q(k)).join(', ');
    const vals = entries.map(([, v]) => ph(v)).join(', ');
    text = engine === 'mssql' ? `INSERT INTO ${tbl} (${names}) OUTPUT ${table.columns.map((c) => `INSERTED.${q(c)}`).join(', ')} VALUES (${vals})`
      : `INSERT INTO ${tbl} (${names}) VALUES (${vals})${engine === 'postgres' ? ` RETURNING ${ret}` : ''}`;
  } else {
    const set = entries.map(([k, v]) => `${q(k)} = ${ph(v)}`).join(', ');
    const { text: w } = compileSql(ast, { engine, colOk, resolve, values });
    if (op === 'update') {
      text = engine === 'mssql' ? `UPDATE TOP (1) ${tbl} SET ${set} OUTPUT ${table.columns.map((c) => `INSERTED.${q(c)}`).join(', ')} WHERE ${w}`
        : `UPDATE ${tbl} SET ${set} WHERE ${w}${engine === 'mysql' ? ' LIMIT 1' : ''}${engine === 'postgres' ? ` RETURNING ${ret}` : ''}`;
    } else {
      text = engine === 'mssql' ? `DELETE TOP (1) FROM ${tbl} OUTPUT ${table.columns.map((c) => `DELETED.${q(c)}`).join(', ')} WHERE ${w}`
        : `DELETE FROM ${tbl} WHERE ${w}${engine === 'mysql' ? ' LIMIT 1' : ''}${engine === 'postgres' ? ` RETURNING ${ret}` : ''}`;
    }
  }
  return { kind: 'sql', engine, text, values: engine === 'mssql' ? Object.fromEntries(values.map((v, i) => [`p${i + 1}`, v])) : values, write: true };
}
