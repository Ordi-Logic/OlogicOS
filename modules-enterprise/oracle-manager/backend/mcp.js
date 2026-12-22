// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages. Outils mutants : run_write_query et kill_session (destructifs,
// refusés tant que readOnlyMode n'est pas explicitement false).
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import { assertWritable } from './routes.js';
import * as O from './ops.js';
import * as V from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { force: true });
  return loadLatest(ctx, ctx.instance.id);
}

export const getInstanceHealth = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  if (!s) return { instanceId: ctx.instance.id, status: 'unknown' };
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, readOnlyMode: ctx.instance.config?.readOnlyMode !== false, status: s.status, error: s.error ?? undefined,
    version: s.version, instanceName: s.instanceName, database: s.dbName, role: s.role, openMode: s.openMode, logMode: s.logMode, uptimeSec: s.uptimeSec,
    sessions: s.sessions, metrics: s.metrics, tablespaces: (s.tablespaces ?? []).slice(0, 100), blockedSessions: s.blocking?.count ?? null, alerts: s.alerts, unavailable: s.unavailable,
  };
});

export const getTablespaces = (args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  const minPct = V.clampInt(args.minUsedPct, 0, 100, 0);
  const list = (s?.tablespaces ?? []).filter((t) => (t.usedPct ?? 0) >= minPct).slice(0, 100);
  return { instanceId: ctx.instance.id, count: list.length, tablespaces: list };
});

export const checkBlockingSessions = (_args, ctx) => guard(async () => {
  const b = await O.liveBlocking(ctx, ctx.instance.config, { redact: true });
  return {
    instanceId: ctx.instance.id, blockedSessions: b.count, maxWaitSec: b.maxWaitSec,
    headBlockers: b.heads.map((h) => ({ sid: h.sid, serial: h.serial, user: h.user, machine: h.machine, program: h.program, status: h.status, blockedCount: h.blockedCount, maxWaitSec: h.maxWaitSec, cycle: h.cycle === true, sql: h.sql })),
    tree: b.heads,
  };
});

export const listSessions = (args, ctx) => guard(async () => {
  const sessions = (await O.listSessions(ctx, ctx.instance.config, { limit: V.clampInt(args.limit, 1, 200, 50) })).map((s) => ({ ...s, sql: V.redactSql(s.sql) }));
  return { instanceId: ctx.instance.id, count: sessions.length, sessions };
});

export const getTopSql = (args, ctx) => guard(async () => {
  const statements = await O.topSql(ctx, ctx.instance.config, { limit: V.clampInt(args.limit, 1, 50, 10) });
  return { instanceId: ctx.instance.id, count: statements.length, statements };
});

export const runReadonlySelect = (args, ctx) => guard(async () => {
  // Toujours en lecture seule, quelle que soit la valeur de readOnlyMode de l'instance.
  const r = await O.runQuery(ctx, ctx.instance.config, { sql: args.query, readOnly: true, maxRows: V.MAX_MCP_ROWS });
  return { instanceId: ctx.instance.id, columns: r.columns, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated, ms: r.ms };
});

// Écriture SQL : exige readOnlyMode=false sur l'instance ET confirm=true ; audité (empreinte seule).
export const runWriteQuery = (args, ctx) => guard(async () => {
  assertWritable(ctx.instance);
  if (args.confirm !== true) throw new V.OraErr('CONFIRM_REQUIRED');
  try {
    const r = await O.runQuery(ctx, ctx.instance.config, { sql: args.query, readOnly: false, maxRows: V.MAX_MCP_ROWS });
    await audit(ctx, ctx.instance, 'query.write', `#${r.hash}`, 'ok', 'mcp');
    return { instanceId: ctx.instance.id, columns: r.columns, rows: r.rows, rowCount: r.rows.length, affectedRows: r.affectedRows, truncated: r.truncated, ms: r.ms };
  } catch (e) { await audit(ctx, ctx.instance, 'query.write', '-', e.code ?? 'error', 'mcp'); throw e; }
});

export const killSession = (args, ctx) => guard(async () => {
  const target = String(args.sid);
  try {
    assertWritable(ctx.instance);
    const r = await O.killSession(ctx, ctx.instance.config, args.sid, args.sid);
    await audit(ctx, ctx.instance, 'mcp.session.kill', target, 'ok');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.session.kill', target, e.code ?? 'error'); throw e; }
});

// Services internes de report-builder (déclarés `internal` : jamais exposés à /mcp ni au Co-Pilote).
export { reportExtract, reportIntrospect } from './report.js';
