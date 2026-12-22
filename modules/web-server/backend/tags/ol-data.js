// <ol-data source table where fields order offset limit one var cache default.<param>> → <script type="application/json" id="var">…</script>
import { parseWhere, DslError } from '../where-dsl.js';
import { buildSelect, findTable } from '../query-builder.js';
import { DataError } from '../db-access.js';
import { safeJson } from './json.js';

const VAR_RE = /^[A-Za-z][\w-]{0,40}$/;
const isTrue = (v) => v === 'true' || v === '1' || v === '';

/** Résolution des paramètres d'une requête : `q.<nom>` (query string), `path.<n>` (segment, base 1) ou `path.<nom>` (API), `user`. */
export function makeResolver(rc, defaults = {}) {
  return (name) => {
    const [kind, key] = name.split('.');
    let v;
    if (kind === 'q') { const all = rc.query?.getAll?.(key) ?? []; v = all.length ? all[0] : undefined; if (v === undefined || v === '') v = defaults[key] ?? defaults[name]; }
    else if (kind === 'path') v = rc.pathParams?.[key] ?? (/^\d+$/.test(key) ? rc.segs?.[Number(key) - 1] : undefined);
    else if (kind === 'user') v = rc.user && rc.user !== 'link' ? String(rc.user) : undefined;
    return v === undefined ? defaults[name] : v;
  };
}

/** Valeur d'attribut numérique : littérale, ou `:q.nom` (résolue). */
function numAttr(raw, resolve) {
  if (raw === undefined || raw === '') return undefined;
  if (raw.startsWith(':')) return resolve(raw.slice(1));
  return raw;
}

export const olData = {
  async render(attrs, rc) {
    const id = VAR_RE.test(attrs.var ?? '') ? attrs.var : 'data';
    if (!rc.dbs?.length) throw new DataError('DB_NOT_CONFIGURED');
    const db = attrs.source ? rc.dbs.find((d) => d.alias === attrs.source) : (rc.dbs.length === 1 ? rc.dbs[0] : null);
    if (!db) throw new DslError('SOURCE_UNKNOWN');
    const table = findTable(db.tables, attrs.table);
    const defaults = {};
    for (const [k, v] of Object.entries(attrs)) if (k.startsWith('default.')) defaults[k.slice(8)] = v;
    const resolve = makeResolver(rc, defaults);
    const engine = await rc.access.engineOf(db);
    const one = attrs.one !== undefined && isTrue(attrs.one);
    const plan = buildSelect({
      engine, table, fields: attrs.fields, where: parseWhere(attrs.where), order: attrs.order,
      offset: numAttr(attrs.offset, resolve), limit: numAttr(attrs.limit, resolve), one, maxRows: db.maxRows, resolve,
    });
    const cacheSeconds = Math.min(Math.max(Number(attrs.cache) || 0, 0), 300);
    const { rows } = await rc.access.run(db, plan, { cacheSeconds });
    const data = one ? (rows[0] ?? null) : rows;
    return { html: `<script type="application/json" id="${id}">${safeJson(data)}</script>` };
  },
};
