// Lectures à la demande et actions d'écriture. Les valeurs sont paramétrées ; les seuls identifiants interpolés
// (ALTER INDEX) sont ceux que SQL Server renvoie lui-même via QUOTENAME() après résolution dans le catalogue.
import { run, rowsOf } from './client.js';
import * as Q from './queries.js';
import * as V from './validate.js';
import { SqlErr } from './validate.js';
import { blockingFromRows } from './collect.js';
import { checkReadOnly, checkWrite } from './tsql.js';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const iso = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null);
const hhmmss = (d) => { const n = num(d); return n === null ? null : Math.floor(n / 10000) * 3600 + (Math.floor(n / 100) % 100) * 60 + (n % 100); };
const STATUS = { 0: 'failed', 1: 'succeeded', 2: 'retry', 3: 'canceled', 4: 'running' };

/** La base doit exister et être ONLINE ; renvoie son nom canonique du catalogue (sert à choisir le pool, jamais interpolé). */
export async function resolveDatabase(ctx, cfg, name, { write = false } = {}) {
  V.checkDbName(name);
  const row = rowsOf(await run(ctx, cfg, ({ query }) => query(Q.DB_LOOKUP, { name })))[0];
  if (!row) throw new SqlErr('NOT_FOUND');
  if (num(row.state) !== 0) throw new SqlErr('DB_UNAVAILABLE');
  if (write && (V.SYSTEM_DBS.has(String(row.name).toLowerCase()) || row.readOnly)) throw new SqlErr('FORBIDDEN');
  return row.name;
}

export async function listFragmentation(ctx, cfg, database, { minPct = 10, minPages = 100, limit = 200 } = {}) {
  const db = await resolveDatabase(ctx, cfg, database);
  const r = await run(ctx, cfg, ({ query }) => query(Q.FRAGMENTATION, {
    limit: V.clampInt(limit, 1, 500, 200), minPages: V.clampInt(minPages, 0, 10_000_000, 100), minPct: { type: 'float', value: Math.min(Math.max(Number(minPct) || 0, 0), 100) },
  }, { timeoutMs: 120_000 }), { database: db });
  return rowsOf(r).map((x) => ({ schema: x.schema, table: x.table, index: x.index, type: x.type, fragPct: Math.round(Number(x.fragPct) * 10) / 10, pages: num(x.pages) }));
}

export async function listMissingIndexes(ctx, cfg, database) {
  const db = await resolveDatabase(ctx, cfg, database);
  const r = await run(ctx, cfg, ({ query }) => query(Q.MISSING_INDEXES, {}, { timeoutMs: 30_000 }), { database: db });
  return rowsOf(r).map((x) => ({ schema: x.schema, table: x.table, equalityColumns: x.equalityColumns, inequalityColumns: x.inequalityColumns, includedColumns: x.includedColumns, seeks: num(x.seeks), scans: num(x.scans), impactPct: Math.round(Number(x.impactPct) * 10) / 10, improvement: Math.round(Number(x.improvement)) }));
}

export async function listSessions(ctx, cfg) {
  const r = await run(ctx, cfg, ({ query }) => query(Q.USER_SESSIONS, {}, { maxRows: 500 }));
  return rowsOf(r).map((x) => ({ ...x, spid: num(x.spid), cpuMs: num(x.cpuMs), reads: num(x.reads), writes: num(x.writes), elapsedMs: num(x.elapsedMs), openTran: num(x.openTran), blockedBy: num(x.blockedBy) ?? 0 }));
}

/** Blocages en direct (T-SQL complet pour l'UI opérateur ; `redact:true` pour le MCP). */
export async function liveBlocking(ctx, cfg, { redact = false } = {}) {
  const r = await run(ctx, cfg, ({ query }) => query(Q.BLOCKING, {}, { maxRows: 500 }));
  return blockingFromRows(rowsOf(r), { redact });
}

export async function listJobs(ctx, cfg) {
  const r = await run(ctx, cfg, ({ query }) => query(Q.JOBS, {}, { maxRows: 500 }));
  return rowsOf(r).map((j) => ({ jobId: String(j.jobId).toLowerCase(), name: j.name, enabled: !!j.enabled, status: num(j.running) === 1 ? 'running' : (STATUS[num(j.lastStatus)] ?? 'unknown'), lastRun: iso(j.lastRun), durationSec: hhmmss(j.lastDuration), message: num(j.lastStatus) === 0 ? V.safeMessage(j.lastMessage) : null }));
}

export async function jobHistory(ctx, cfg, jobId) {
  const id = V.checkJobId(jobId);
  const r = await run(ctx, cfg, ({ query }) => query(Q.JOB_HISTORY, { jobId: id }));
  return rowsOf(r).map((h) => ({ id: num(h.id), stepId: num(h.stepId), stepName: h.stepName, status: STATUS[num(h.status)] ?? 'unknown', runAt: iso(h.runAt), durationSec: hhmmss(h.duration), message: V.safeMessage(h.message, 1000) }));
}

export async function failedJobs(ctx, cfg, sinceHours = 24) {
  const hours = V.clampInt(sinceHours, 1, 24 * 90, 24);
  const r = await run(ctx, cfg, ({ query }) => query(Q.FAILED_JOBS, { hours }, { maxRows: 200 }));
  return rowsOf(r).map((h) => ({ job: h.jobName, stepId: num(h.stepId), stepName: h.stepName, runAt: iso(h.runAt), durationSec: hhmmss(h.duration), message: V.safeMessage(h.message, 500) }));
}

// ── Écritures (l'appelant a déjà vérifié readOnlyMode === false) ───────────────────────────────────
/** ALTER INDEX … REORGANIZE | REBUILD sur un index (ou ALL) résolu dans le catalogue. */
export async function maintainIndex(ctx, cfg, { database, schema, table, index = null, action, online = false }) {
  if (action !== 'reorganize' && action !== 'rebuild') throw new SqlErr('invalid_input');
  V.checkSchema(schema); V.checkIdent(table, 'table');
  if (index !== null && index !== undefined && index !== '') V.checkIdent(index, 'index'); else index = null;
  const db = await resolveDatabase(ctx, cfg, database, { write: true });
  if (online) {
    const ed = num(rowsOf(await run(ctx, cfg, ({ query }) => query(Q.ENGINE_EDITION)))[0]?.engineEdition);
    if (![3, 5, 8].includes(ed)) throw new SqlErr('invalid_input', 'ONLINE non supporté par cette édition');
  }
  return run(ctx, cfg, async ({ query }) => {
    const rows = rowsOf(await query(Q.RESOLVE_INDEX, { schema, table, index }));
    if (!rows.length || rows.some((r) => !r.qSchema || !r.qTable || (index && !r.qIndex))) throw new SqlErr('NOT_FOUND');
    const { qSchema, qTable } = rows[0];
    const target = index ? rows[0].qIndex : 'ALL';
    const stmt = action === 'reorganize' ? `ALTER INDEX ${target} ON ${qSchema}.${qTable} REORGANIZE` : `ALTER INDEX ${target} ON ${qSchema}.${qTable} REBUILD WITH (ONLINE = ${online ? 'ON' : 'OFF'})`;
    const t0 = Date.now();
    await query(stmt, {}, { timeoutMs: 900_000 });
    return { ok: true, ms: Date.now() - t0, database: db, schema, table, index: index ?? null, action, online: !!online };
  }, { database: db });
}

/** KILL <spid> : l'entier est validé puis seul cet entier est interpolé (KILL n'accepte pas de paramètre). */
export async function killSession(ctx, cfg, spidIn, confirm) {
  const spid = V.checkSpid(spidIn);
  if (String(confirm) !== String(spid)) throw new SqlErr('invalid_input', 'confirmation requise');
  return run(ctx, cfg, async ({ query }) => {
    const s = rowsOf(await query(Q.KILL_PREFLIGHT, { spid }))[0];
    if (!s) throw new SqlErr('NOT_FOUND');
    if (!s.isUser || s.isSelf) throw new SqlErr('FORBIDDEN');
    await query(`KILL ${Number(spid)}`);
    return { ok: true, spid };
  });
}

export async function startJob(ctx, cfg, jobIdIn) {
  const jobId = V.checkJobId(jobIdIn);
  return run(ctx, cfg, async ({ query }) => {
    const row = rowsOf(await query(Q.JOB_BY_ID, { jobId }))[0];
    if (!row) throw new SqlErr('NOT_FOUND');
    await query('EXEC msdb.dbo.sp_start_job @job_id = @jobId', { jobId });
    return { ok: true, job: row.name, jobId };
  });
}

// ── Console T-SQL ──────────────────────────────────────────────────────────────────────────────────
const toCell = (v) => (v instanceof Date ? v.toISOString() : Buffer.isBuffer(v) ? `0x${v.toString('hex').slice(0, 64)}` : typeof v === 'bigint' ? String(v) : v);

/**
 * Lecture seule (toujours pour le MCP) : une instruction SELECT/WITH validée par tokenizer, exécutée dans une transaction
 * annulée systématiquement, LOCK_TIMEOUT court, lignes plafonnées. Lecture-écriture (admin, appelant) : T-SQL libre mais audité.
 */
export async function runQuery(ctx, cfg, { database, sql, readOnly, maxRows }) {
  const checked = readOnly ? checkReadOnly(sql) : checkWrite(sql); // validation avant tout appel au serveur
  const db = database ? await resolveDatabase(ctx, cfg, database, { write: !readOnly }) : undefined;
  const text = readOnly ? `SET LOCK_TIMEOUT 5000; SET NOCOUNT ON;\n${checked.text}` : checked.text;
  const t0 = Date.now();
  const r = await run(ctx, cfg, ({ query }) => query(text, {}, { rollback: readOnly, maxRows, timeoutMs: readOnly ? 10_000 : 60_000 }), { database: db, timeoutMs: 8000 });
  return {
    columns: r.columns, rows: r.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, toCell(v)]))),
    truncated: r.truncated, ms: Date.now() - t0, hash: checked.hash, length: checked.text.length,
  };
}
