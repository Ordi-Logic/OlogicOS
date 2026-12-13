// Lectures à la demande (sessions, explorateur, maintenance) et actions d'administration.
// Les identifiants (schéma, table) ne sont jamais interpolés tels quels : ils sont d'abord résolus par le catalogue, puis quotés.
import { run, rowsOf } from './client.js';
import * as Q from './queries.js';
import { PgErr, PAGE_SIZE, TEMPLATE_DBS, checkDbName, checkIdent, checkPid, hashSql, num, quoteIdent, redactSql } from './validate.js';
import { prepareReadOnly } from './sqlscan.js';
import { blockingFromRows } from './collect.js';

const round1 = (n) => Math.round(n * 10) / 10;
const iso = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null);

// ── Sessions & blocages ───────────────────────────────────────────────────────────────────────────
/** Sessions clientes en direct. `redact` : littéraux SQL masqués (MCP). */
export async function listSessions(ctx, cfg, { redact = false } = {}) {
  const rows = rowsOf(await run(ctx, cfg, ({ query }) => query(Q.SESSIONS)));
  return rows.map((r) => ({
    pid: num(r.pid), user: r.user ?? null, db: r.db ?? null, app: r.app ?? null, host: r.host ?? null, state: r.state ?? null,
    waitType: r.waitType ?? null, waitEvent: r.waitEvent ?? null, queryMs: num(r.queryMs), stateMs: num(r.stateMs), xactMs: num(r.xactMs), backendStart: iso(r.backendStart),
    blockedBy: (r.blockedBy ?? []).map(Number), restricted: r.sqlText === '<insufficient privilege>',
    sql: redact ? redactSql(r.sqlText, 500) : (r.sqlText ?? null),
  }));
}

export async function liveBlocking(ctx, cfg, { redact = true } = {}) {
  const rows = rowsOf(await run(ctx, cfg, ({ query }) => query(Q.BLOCKING)));
  return blockingFromRows(rows, { redact });
}

/** Contrôles communs cancel/terminate : processus client uniquement, jamais un processus système ni nos propres connexions. */
async function checkTarget(ctx, cfg, rawPid) {
  const pid = checkPid(rawPid);
  const row = rowsOf(await run(ctx, cfg, ({ query }) => query(Q.SESSION_TARGET, [pid])))[0];
  if (!row) throw new PgErr('NOT_FOUND');
  if (row.backendType !== 'client backend' || row.self === true || String(row.app ?? '').startsWith('ologicos')) throw new PgErr('FORBIDDEN');
  return pid;
}

/** Annule la requête en cours (pg_cancel_backend). `confirm` doit rejouer le pid. */
export async function cancelSession(ctx, cfg, rawPid, confirm) {
  const pid = await checkTarget(ctx, cfg, rawPid);
  if (checkPid(confirm) !== pid) throw new PgErr('invalid_input', 'confirmation');
  const ok = rowsOf(await run(ctx, cfg, ({ query }) => query(Q.CANCEL, [pid])))[0]?.ok === true;
  return { pid, ok };
}

/** Termine la session (pg_terminate_backend). `confirm` doit rejouer le pid. */
export async function terminateSession(ctx, cfg, rawPid, confirm) {
  const pid = await checkTarget(ctx, cfg, rawPid);
  if (checkPid(confirm) !== pid) throw new PgErr('invalid_input', 'confirmation');
  const ok = rowsOf(await run(ctx, cfg, ({ query }) => query(Q.TERMINATE, [pid])))[0]?.ok === true;
  return { pid, ok };
}

// ── Explorateur ───────────────────────────────────────────────────────────────────────────────────
const dbOpt = (database) => ({ database: checkDbName(database), timeoutMs: 10_000 });
const bytes = (v) => num(v);

export async function listDatabases(ctx, cfg) {
  const r = rowsOf(await run(ctx, cfg, ({ query }) => query(Q.LIST_DATABASES)));
  return r.map((d) => d.name).filter((n) => !TEMPLATE_DBS.has(n));
}

export async function listSchemas(ctx, cfg, database) {
  return rowsOf(await run(ctx, cfg, ({ query }) => query(Q.SCHEMAS), dbOpt(database))).map((r) => r.name);
}

/** Tables, vues, index et fonctions d'un schéma. */
export async function listSchemaObjects(ctx, cfg, database, schema) {
  checkIdent(schema, 'schéma');
  return run(ctx, cfg, async ({ query }) => {
    const [rel, idx, fn] = await Promise.all([query(Q.RELATIONS, [schema]), query(Q.SCHEMA_INDEXES, [schema]), query(Q.SCHEMA_FUNCTIONS, [schema])]);
    const FN_KIND = { f: 'function', p: 'procedure', a: 'aggregate', w: 'window' };
    return {
      relations: rel.rows.map((r) => ({ name: r.name, kind: r.kind, estRows: r.estRows === null ? null : Math.max(0, Math.round(num(r.estRows) ?? 0)), totalBytes: bytes(r.totalBytes), tableBytes: bytes(r.tableBytes), indexBytes: bytes(r.indexBytes) })),
      indexes: idx.rows.map((r) => ({ name: r.name, table: r.table, def: r.def })),
      functions: fn.rows.map((r) => ({ name: r.name, args: r.args, lang: r.lang, kind: FN_KIND[r.kind] ?? 'function' })),
    };
  }, dbOpt(database));
}

/** Existence prouvée par le catalogue : renvoie les noms EXACTS (schéma, relation, type) ou lève NOT_FOUND. */
async function resolveRelation(query, schema, name) {
  checkIdent(schema, 'schéma'); checkIdent(name, 'relation');
  const r = (await query(Q.RESOLVE_RELATION, [schema, name])).rows[0];
  if (!r) throw new PgErr('NOT_FOUND');
  return r;
}

export async function describeTable(ctx, cfg, database, schema, table) {
  return run(ctx, cfg, async ({ query }) => {
    const rel = await resolveRelation(query, schema, table);
    const [cols, cons, idx, size] = await Promise.all([
      query(Q.COLUMNS, [rel.schema, rel.name]), query(Q.CONSTRAINTS, [rel.schema, rel.name]), query(Q.TABLE_INDEXES, [rel.schema, rel.name]), query(Q.TABLE_SIZES, [rel.schema, rel.name]),
    ]);
    const CON = { p: 'primary', f: 'foreign', u: 'unique', c: 'check' };
    const pkCols = new Set();
    const constraints = cons.rows.map((c) => {
      if (c.type === 'p') { const m = /\(([^)]*)\)/.exec(c.def ?? ''); for (const n of (m?.[1] ?? '').split(',')) pkCols.add(n.trim().replaceAll('"', '')); }
      return { name: c.name, type: CON[c.type] ?? c.type, def: c.def };
    });
    const s = size.rows[0] ?? {};
    return {
      schema: rel.schema, name: rel.name, kind: rel.kind,
      columns: cols.rows.map((c) => ({ pos: num(c.pos), name: c.name, type: c.type, nullable: c.nullable === true, default: c.default ?? null, primary: pkCols.has(c.name) })),
      constraints, indexes: idx.rows.map((i) => ({ name: i.name, def: i.def, bytes: bytes(i.bytes), unique: i.unique === true, primary: i.primary === true })),
      totalBytes: bytes(s.totalBytes), tableBytes: bytes(s.tableBytes), indexBytes: bytes(s.indexBytes), estRows: s.estRows === null || s.estRows === undefined ? null : Math.max(0, Math.round(num(s.estRows) ?? 0)),
    };
  }, dbOpt(database));
}

/** Aperçu paginé (100 lignes) : identifiants résolus par catalogue puis quotés ; lecture seule garantie par le moteur. */
export async function previewTable(ctx, cfg, database, schema, table, page = 0) {
  const offset = Math.min(Math.max(Math.trunc(Number(page) || 0), 0), 100_000) * PAGE_SIZE;
  return run(ctx, cfg, async ({ query, readOnlyQuery }) => {
    const rel = await resolveRelation(query, schema, table);
    const t0 = Date.now();
    const r = await readOnlyQuery(`SELECT * FROM ${quoteIdent(rel.schema)}.${quoteIdent(rel.name)} LIMIT ${PAGE_SIZE} OFFSET ${offset}`, { maxRows: PAGE_SIZE, timeoutMs: 15_000 });
    return { columns: r.columns, rows: r.rows, page: offset / PAGE_SIZE, pageSize: PAGE_SIZE, ms: Date.now() - t0 };
  }, dbOpt(database));
}

// ── Maintenance ───────────────────────────────────────────────────────────────────────────────────
/** Tables par lignes mortes / taille et index inutilisés, en direct pour une base. */
export async function maintenanceOverview(ctx, cfg, database) {
  return run(ctx, cfg, async ({ query }) => {
    const [dead, size, unused] = await Promise.all([query(Q.TABLES_BY_DEAD), query(Q.TABLES_BY_SIZE), query(Q.UNUSED_INDEXES)]);
    const row = (r) => {
      const live = num(r.live) ?? 0; const d = num(r.dead) ?? 0;
      return { database, schema: r.schema, table: r.table, live, dead: d, bloatPct: live + d > 0 ? round1((d / (live + d)) * 100) : 0, totalBytes: num(r.totalBytes), tableBytes: num(r.tableBytes), lastVacuum: iso(r.lastVacuum), lastAutovacuum: iso(r.lastAutovacuum), lastAnalyze: iso(r.lastAnalyze), lastAutoanalyze: iso(r.lastAutoanalyze) };
    };
    return { topDead: dead.rows.map(row), topSize: size.rows.map(row), unusedIndexes: unused.rows.map((r) => ({ database, schema: r.schema, table: r.table, index: r.index, bytes: num(r.bytes) })) };
  }, dbOpt(database));
}

/** VACUUM (ANALYZE) d'une table (hors transaction : auto-commit sur une connexion du pool). */
export async function vacuumAnalyze(ctx, cfg, { database, schema, table }) {
  return run(ctx, cfg, async ({ query, utility }) => {
    const rel = await resolveRelation(query, schema, table);
    if (!['r', 'm', 'p'].includes(rel.kind)) throw new PgErr('invalid_input', 'relation');
    const t0 = Date.now();
    await utility(`VACUUM (ANALYZE) ${quoteIdent(rel.schema)}.${quoteIdent(rel.name)}`, { timeoutMs: 300_000 });
    return { ok: true, ms: Date.now() - t0 };
  }, { database: checkDbName(database), timeoutMs: 300_000 });
}

/** REINDEX TABLE (verrouille les écritures sur la table) — réservé aux admins par la route. */
export async function reindexTable(ctx, cfg, { database, schema, table }) {
  return run(ctx, cfg, async ({ query, utility }) => {
    const rel = await resolveRelation(query, schema, table);
    if (!['r', 'm', 'p'].includes(rel.kind)) throw new PgErr('invalid_input', 'relation');
    const t0 = Date.now();
    await utility(`REINDEX TABLE ${quoteIdent(rel.schema)}.${quoteIdent(rel.name)}`, { timeoutMs: 300_000 });
    return { ok: true, ms: Date.now() - t0 };
  }, { database: checkDbName(database), timeoutMs: 300_000 });
}

// ── Console SQL ───────────────────────────────────────────────────────────────────────────────────
/**
 * Lecture seule : analyse lexicale (une instruction, mots-clés/fonctions interdits) PUIS BEGIN READ ONLY côté moteur (le connecteur
 * envoie chaque commande séparément et la requête en protocole étendu). Écriture : seulement si l'instance l'autorise (la route vérifie
 * le rôle admin) ; une seule instruction, session remise à zéro ensuite (DISCARD ALL).
 */
export async function runQuery(ctx, cfg, { database, sql, readOnly, maxRows }) {
  if (database !== undefined) checkDbName(database);
  const t0 = Date.now();
  if (readOnly) {
    const { text, hash } = prepareReadOnly(sql);
    const r = await run(ctx, cfg, ({ readOnlyQuery }) => readOnlyQuery(text, { maxRows, timeoutMs: 15_000 }), { database, timeoutMs: 15_000 });
    return { columns: r.columns, rows: r.rows, truncated: r.truncated, ms: Date.now() - t0, hash };
  }
  if (typeof sql !== 'string' || !sql.trim()) throw new PgErr('invalid_input', 'sql vide');
  const text = sql.trim().replace(/;+\s*$/, '');
  const r = await run(ctx, cfg, ({ query }) => query(text, [], { maxRows, timeoutMs: 15_000, reset: true }), { database, timeoutMs: 15_000 });
  return { columns: r.columns, rows: r.rows, truncated: r.truncated, ms: Date.now() - t0, hash: hashSql(text) };
}
