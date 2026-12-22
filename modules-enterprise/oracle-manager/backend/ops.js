// Opérations à la demande : sessions, blocages, top SQL, arrêt de session, console SQL.
import { run, rowsOf } from './client.js';
import { OraErr, clampInt, redactSql, checkSid } from './validate.js';
import { checkReadOnly, checkWrite } from './sql.js';
import { Q } from './queries.js';

const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export const listSessions = async (ctx, cfg, { limit = 200 } = {}) => {
  const r = await run(ctx, cfg, ({ query }) => query(Q.sessionList, { n: clampInt(limit, 1, 500, 200) }, { maxRows: 500 }));
  return rowsOf(r).map((s) => ({ sid: n(s.SID), serial: n(s.SERIAL), user: s.USERNAME, status: s.STATUS, osUser: s.OSUSER, machine: s.MACHINE, program: s.PROGRAM, module: s.MODULE, blockedBy: n(s.BLOCKED_BY), event: s.EVENT, waitClass: s.WAIT_CLASS, waitSec: n(s.WAIT_S), lastCallSec: n(s.LAST_CALL_S), sqlId: s.SQL_ID, sql: s.SQL_TEXT ?? null }));
};

/** Arbre de blocage à partir de v$session.blocking_session : racines = sessions qui bloquent sans être bloquées (ou cycle). */
export function buildBlocking(rows, { redact = false } = {}) {
  const by = new Map(rows.map((s) => [Number(s.SID), { sid: Number(s.SID), serial: n(s.SERIAL), blockedBy: n(s.BLOCKED_BY), user: s.USERNAME, machine: s.MACHINE, program: s.PROGRAM, status: s.STATUS, event: s.EVENT, waitSec: n(s.WAIT_S) ?? 0, sqlId: s.SQL_ID, sql: redact ? redactSql(s.SQL_TEXT) : (s.SQL_TEXT ?? null), children: [] }]));
  const roots = [];
  for (const node of by.values()) {
    const parent = node.blockedBy !== null ? by.get(node.blockedBy) : null;
    if (parent) parent.children.push(node); else if (node.blockedBy === null) roots.push(node);
  }
  // Cycle (interblocage) : des nœuds bloqués n'apparaissent sous aucune racine.
  const seen = new Set();
  const walk = (x) => { if (seen.has(x.sid)) return { count: 0, max: 0 }; seen.add(x.sid); let count = 0; let max = 0; for (const c of x.children) { const r = walk(c); count += 1 + r.count; max = Math.max(max, c.waitSec, r.max); } x.blockedCount = count; x.maxWaitSec = max; return { count, max }; };
  for (const r of roots) walk(r);
  const heads = roots.filter((x) => x.children.length);
  for (const x of by.values()) if (!seen.has(x.sid) && x.blockedBy !== null) { x.cycle = true; x.blockedCount = x.blockedCount ?? 1; x.maxWaitSec = x.waitSec; heads.push(x); seen.add(x.sid); }
  const blocked = [...by.values()].filter((x) => x.blockedBy !== null);
  return { count: blocked.length, maxWaitSec: blocked.reduce((a, x) => Math.max(a, x.waitSec), 0), heads };
}

export async function liveBlocking(ctx, cfg, opts) {
  const r = await run(ctx, cfg, ({ query }) => query(Q.blocking, [], { maxRows: 1000 }));
  return buildBlocking(rowsOf(r), opts);
}

export async function topSql(ctx, cfg, { limit = 20 } = {}) {
  const r = await run(ctx, cfg, ({ query }) => query(Q.topSql, { n: clampInt(limit, 1, 100, 20) }, { maxRows: 100 }));
  return rowsOf(r).map((s) => ({ sqlId: s.SQL_ID, elapsedSec: n(s.ELAPSED_S), cpuSec: n(s.CPU_S), executions: n(s.EXECUTIONS), bufferGets: n(s.BUFFER_GETS), diskReads: n(s.DISK_READS), schema: s.SCHEMA_NAME, sql: redactSql(s.SQL_TEXT) }));
}

/** ALTER SYSTEM KILL SESSION : `confirm` doit égaler le SID ; refus pour le compte de supervision lui-même. */
export async function killSession(ctx, cfg, sidIn, confirm) {
  const sid = checkSid(sidIn);
  if (Number(confirm) !== sid) throw new OraErr('invalid_input', 'confirmation invalide');
  return run(ctx, cfg, async ({ query, kill }) => {
    const t = rowsOf(await query(Q.killTarget, { sid }))[0];
    if (!t) throw new OraErr('NOT_FOUND');
    if (String(t.USERNAME ?? '').toUpperCase() === String(cfg.username ?? '').toUpperCase()) throw new OraErr('FORBIDDEN');
    await kill(Number(t.SID), Number(t.SERIAL));
    return { ok: true, sid, serial: Number(t.SERIAL) };
  });
}

/** Console SQL. Lecture : SELECT/WITH + transaction READ ONLY du moteur. Écriture : une instruction, hors PL/SQL et opérations d'instance. */
export async function runQuery(ctx, cfg, { sql, readOnly = true, maxRows }) {
  const { text, hash } = readOnly ? checkReadOnly(sql) : checkWrite(sql);
  const t0 = Date.now();
  const r = await run(ctx, cfg, ({ userQuery }) => userQuery(text, { readOnly, maxRows, timeoutMs: readOnly ? 15_000 : 60_000 }), { timeoutMs: 8000 });
  return { columns: r.columns, rows: r.rows, truncated: r.truncated, ms: Date.now() - t0, hash, ...(r.affectedRows !== undefined ? { affectedRows: r.affectedRows } : {}) };
}
