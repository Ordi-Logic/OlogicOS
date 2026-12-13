// Lectures à la demande et actions d'administration. Valeurs toujours paramétrées (?) ; identifiants (base, table) jamais interpolés tels quels :
// leur existence est prouvée par information_schema (requête paramétrée), puis les noms RENVOYÉS sont quotés avec des backticks.
import { run, rowsOf, detectEngine } from './client.js';
import * as Q from './queries.js';
import { blockingFromRows } from './collect.js';
import { prepareReadOnly, prepareWrite } from './sqlscan.js';
import { MyErr, checkDbName, checkName, quoteIdent, num, redactSql, clampInt, PAGE_SIZE, MAX_UI_ROWS, LONG_QUERY_SEC } from './validate.js';

const isSystemThread = (p) => p.user === 'system user' || p.user === 'event_scheduler' || p.command === 'Daemon';

/** Processus (hors threads du pool de OlogicOS). `redact` : littéraux SQL masqués (événements, MCP). */
export async function listSessions(ctx, cfg, { redact = false } = {}) {
  return run(ctx, cfg, async ({ query, ownThreadIds }) => {
    const rows = rowsOf(await query(Q.PROCESSLIST));
    const own = new Set(ownThreadIds());
    return rows.filter((r) => !own.has(num(r.id))).map((r) => {
      const p = { id: num(r.id), user: r.user, host: r.host, db: r.db, command: r.command, time: num(r.time) ?? 0, state: r.state };
      return {
        ...p, system: isSystemThread(p), active: p.command !== 'Sleep', long: p.command === 'Query' && p.time > LONG_QUERY_SEC,
        sql: redact ? redactSql(r.info, 500) : (r.info ?? null),
      };
    });
  });
}

export async function liveBlocking(ctx, cfg, { redact = false } = {}) {
  return run(ctx, cfg, async ({ query }) => {
    const server = rowsOf(await query(Q.SERVER))[0];
    const flavor = detectEngine(server).flavor;
    const [trx, procs] = await Promise.all([query(Q.TRX), query(Q.PROCESSLIST)]);
    let waits = null;
    try { waits = rowsOf(await query(Q.lockWaits(flavor))); } catch { /* vue refusée : repli sur les transactions en attente sans bloqueur connu */ }
    const procRows = rowsOf(procs).map((p) => ({ ...p, id: num(p.id) }));
    return blockingFromRows(rowsOf(trx), waits, procRows, { redact });
  });
}

const dbRow = (d) => {
  const data = num(d.dataBytes) ?? 0; const index = num(d.indexBytes) ?? 0; const free = num(d.freeBytes) ?? 0;
  return { name: d.name, charset: d.charset, tables: num(d.tables) ?? 0, dataBytes: data, indexBytes: index, freeBytes: free, sizeBytes: data + index, fragPct: data + index + free > 0 ? Math.round((free / (data + index + free)) * 1000) / 10 : 0, engines: String(d.engines ?? '').split(',').filter(Boolean) };
};
export const listDatabases = (ctx, cfg) => run(ctx, cfg, async ({ query }) => rowsOf(await query(Q.DATABASES, [], { timeoutMs: 20_000 })).map(dbRow), { timeoutMs: 20_000 });

async function resolveDb(query, name) {
  checkDbName(name);
  const r = rowsOf(await query(Q.RESOLVE_DB, [name]))[0];
  if (!r) throw new MyErr('NOT_FOUND');
  return r;
}
async function resolveTable(query, db, table) {
  checkDbName(db); checkName(table, 'table');
  const r = rowsOf(await query(Q.RESOLVE_TABLE, [db, table]))[0];
  if (!r) throw new MyErr('NOT_FOUND');
  return r;
}

/** Base → tables, vues, procédures/fonctions stockées. */
export function listObjects(ctx, cfg, database) {
  return run(ctx, cfg, async ({ query }) => {
    const d = await resolveDb(query, database);
    const [tables, routines] = await Promise.all([query(Q.OBJECTS_TABLES, [d.name]), query(Q.OBJECTS_ROUTINES, [d.name])]);
    const all = rowsOf(tables).map((t) => ({
      name: t.name, kind: t.type === 'VIEW' || t.type === 'SYSTEM VIEW' ? 'view' : 'table', engine: t.engine ?? null, rows: num(t.tableRows),
      dataBytes: num(t.dataBytes) ?? 0, indexBytes: num(t.indexBytes) ?? 0, freeBytes: num(t.freeBytes) ?? 0,
    }));
    return {
      database: d.name, charset: d.charset, tables: all.filter((t) => t.kind === 'table'), views: all.filter((t) => t.kind === 'view'),
      routines: rowsOf(routines).map((r) => ({ name: r.name, type: r.type })),
    };
  });
}

/** Colonnes, clés primaires/étrangères, index, moteur, lignes estimées. */
export function describeTable(ctx, cfg, database, table) {
  return run(ctx, cfg, async ({ query }) => {
    const t = await resolveTable(query, database, table);
    const [cols, idx, fks, stat] = await Promise.all([
      query(Q.COLUMNS, [t.db, t.name]), query(Q.INDEXES, [t.db, t.name]), query(Q.FOREIGN_KEYS, [t.db, t.name]),
      query(`SELECT /*+ SET_VAR(information_schema_stats_expiry=0) */ TABLE_ROWS AS tableRows, DATA_LENGTH AS dataBytes, INDEX_LENGTH AS indexBytes, DATA_FREE AS freeBytes FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`, [t.db, t.name]),
    ]);
    const indexes = new Map();
    for (const r of rowsOf(idx)) {
      const e = indexes.get(r.name) ?? { name: r.name, unique: Number(r.nonUnique) === 0, primary: r.name === 'PRIMARY', type: r.type, columns: [] };
      e.columns.push(r.col); indexes.set(r.name, e);
    }
    const fkMap = new Map();
    for (const r of rowsOf(fks)) {
      const e = fkMap.get(r.name) ?? { name: r.name, columns: [], refDatabase: r.refDb, refTable: r.refTable, refColumns: [], onUpdate: r.onUpdate, onDelete: r.onDelete };
      e.columns.push(r.col); e.refColumns.push(r.refCol); fkMap.set(r.name, e);
    }
    const s = rowsOf(stat)[0] ?? {};
    return {
      database: t.db, table: t.name, kind: t.type === 'VIEW' ? 'view' : 'table', engine: t.engine ?? null, rows: num(s.tableRows),
      dataBytes: num(s.dataBytes) ?? 0, indexBytes: num(s.indexBytes) ?? 0, freeBytes: num(s.freeBytes) ?? 0,
      columns: rowsOf(cols).map((c) => ({ name: c.name, type: c.type, nullable: c.nullable === 'YES', default: c.defaultValue ?? null, key: c.columnKey || null, extra: c.extra || null })),
      indexes: [...indexes.values()], foreignKeys: [...fkMap.values()],
    };
  });
}

/** Aperçu paginé (100 lignes) : toujours en lecture seule, quelle que soit la configuration de l'instance. */
export function previewTable(ctx, cfg, database, table, page = 0) {
  const p = clampInt(page, 0, 100_000, 0);
  return run(ctx, cfg, async ({ query, userQuery }) => {
    const t = await resolveTable(query, database, table);
    const r = await userQuery(`SELECT * FROM ${quoteIdent(t.db)}.${quoteIdent(t.name)} LIMIT ${PAGE_SIZE + 1} OFFSET ${p * PAGE_SIZE}`, { readOnly: true, maxRows: PAGE_SIZE + 1, timeoutMs: 15_000 });
    const more = r.rows.length > PAGE_SIZE || r.truncated;
    return { database: t.db, table: t.name, page: p, pageSize: PAGE_SIZE, columns: r.columns, rows: r.rows.slice(0, PAGE_SIZE), hasMore: more };
  });
}

/** Santé des tables « à la demande » : top taille et top fragmentation (statistiques fraîches). */
export function maintenanceOverview(ctx, cfg) {
  return run(ctx, cfg, async ({ query }) => {
    const [a, b] = await Promise.all([query(Q.TABLES_BY_SIZE, [], { timeoutMs: 20_000 }), query(Q.TABLES_BY_FREE, [], { timeoutMs: 20_000 })]);
    const row = (r) => {
      const data = num(r.dataBytes) ?? 0; const index = num(r.indexBytes) ?? 0; const free = num(r.freeBytes) ?? 0;
      return { database: r.db, table: r.name, engine: r.engine ?? null, rows: num(r.tableRows), dataBytes: data, indexBytes: index, freeBytes: free, fragPct: data + index + free > 0 ? Math.round((free / (data + index + free)) * 1000) / 10 : 0 };
    };
    return { topSize: rowsOf(a).map(row), topFragmented: rowsOf(b).map(row) };
  }, { timeoutMs: 20_000 });
}

/** ANALYZE | OPTIMIZE TABLE (motif strict côté connecteur). Les noms viennent d'information_schema, puis sont quotés. */
export async function tableMaintenance(ctx, cfg, { database, table, action }) {
  if (action !== 'analyze' && action !== 'optimize') throw new MyErr('invalid_input', 'action');
  return run(ctx, cfg, async ({ query, utility }) => {
    const t = await resolveTable(query, database, table);
    if (t.type !== 'BASE TABLE') throw new MyErr('invalid_input', 'table');
    const r = await utility(`${action === 'analyze' ? 'ANALYZE' : 'OPTIMIZE'} TABLE ${quoteIdent(t.db)}.${quoteIdent(t.name)}`, { timeoutMs: 300_000 });
    // MySQL/MariaDB renvoient des lignes (Msg_type, Msg_text) ; `status`/`error` y signalent un échec fonctionnel
    const bad = r.rows.some((x) => /^(error)$/i.test(String(x.Msg_type ?? x.msg_type ?? '')));
    return { ok: !bad, database: t.db, table: t.name, action, messages: r.rows.slice(0, 5).map((x) => ({ type: x.Msg_type ?? x.msg_type, text: String(x.Msg_text ?? x.msg_text ?? '').slice(0, 200) })) };
  }, { timeoutMs: 300_000 });
}

/**
 * KILL QUERY | KILL CONNECTION. `confirm` doit rejouer l'identifiant (confirmation explicite). Le thread est relu dans PROCESSLIST :
 * les threads système (`system user`, `event_scheduler`, `Daemon`) et ceux du pool de supervision sont refusés.
 */
export async function killProcess(ctx, cfg, id, confirm, type) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new MyErr('invalid_input', 'processId');
  if (type !== 'query' && type !== 'connection') throw new MyErr('invalid_input', 'killType');
  if (Number(confirm) !== id) throw new MyErr('invalid_input', 'confirm');
  return run(ctx, cfg, async ({ query, kill, ownThreadIds }) => {
    if (ownThreadIds().includes(id)) throw new MyErr('FORBIDDEN');
    const p = rowsOf(await query(Q.PROCESS_BY_ID, [id]))[0];
    if (!p) throw new MyErr('NOT_FOUND');
    if (isSystemThread(p)) throw new MyErr('FORBIDDEN');
    await kill(id, type);
    return { ok: true, id, type };
  });
}

/** Console SQL. `readOnly` : analyse lexicale + READ ONLY garanti par le moteur. Sinon (admin) : une instruction, 15 s. */
export async function runQuery(ctx, cfg, { database, sql, readOnly = true, maxRows = MAX_UI_ROWS }) {
  if (database !== undefined && database !== null && database !== '') checkDbName(database);
  const { text, hash } = readOnly ? prepareReadOnly(sql) : prepareWrite(sql);
  const t0 = Date.now();
  const r = await run(ctx, cfg, ({ userQuery }) => userQuery(text, { readOnly, maxRows, timeoutMs: 15_000, database: database || undefined }), { timeoutMs: 15_000 });
  return { columns: r.columns, rows: r.rows, truncated: r.truncated === true, ms: Date.now() - t0, hash, readOnly, ...(r.affectedRows !== undefined ? { affectedRows: r.affectedRows } : {}) };
}
