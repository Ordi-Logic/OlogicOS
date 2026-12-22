// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages. SQL toujours masqué (littéraux) avant exposition.
// Seul `postgres_manager_terminate_session` modifie quelque chose (destructive : validation humaine côté Co-Pilote) ; il est audité.
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as M from './maintenance.js';
import * as V from './validate.js';
import { runBackup } from './backup.js';
import { backupJobs, summary } from './backupJobs.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const notTemplate = (name) => { if (!V.canReadDb(V.checkDbName(name))) throw new V.PgErr('FORBIDDEN'); return name; };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { force: true });
  return loadLatest(ctx, ctx.instance.id);
}

export const getServerHealth = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  if (!s) return { instanceId: ctx.instance.id, status: 'unknown' };
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, allowWriteQueries: ctx.instance.config?.allowWriteQueries === true, status: s.status, error: s.error ?? undefined,
    version: s.version, majorVersion: s.major, role: s.role, uptimeSec: s.uptimeSec,
    connections: s.connections ? { total: s.connections.total, max: s.connections.max, usedPct: s.connections.usedPct, active: s.connections.active, idle: s.connections.idle, idleInTransaction: s.connections.idleInTx, waitingOnLock: s.connections.waiting, longRunning: s.connections.longRunning, idleInTransactionLong: s.connections.idleInTxLong } : null,
    cacheHitPct: s.totals?.cacheHitPct ?? null, transactionsPerSec: s.totals?.txPerSec ?? null, totalSizeBytes: s.totals?.sizeBytes ?? null,
    databases: (s.databases ?? []).slice(0, 100).map((d) => ({ name: d.name, sizeBytes: d.sizeBytes, connections: d.connections, cacheHitPct: d.cacheHitPct, commits: d.commits, rollbacks: d.rollbacks, deadlocks: d.deadlocks, tempBytes: d.tempBytes, extensions: d.extensions?.map((e) => e.name) ?? null })),
    replication: s.replication, blockedSessions: s.blocking?.count ?? null, alerts: s.alerts, unavailable: s.unavailable,
  };
});

export const getActiveQueriesAndLocks = (args, ctx) => guard(async () => {
  const limit = V.clampInt(args.limit, 1, 100, 50);
  const [sessions, b] = await Promise.all([M.listSessions(ctx, ctx.instance.config, { redact: true }), M.liveBlocking(ctx, ctx.instance.config, { redact: true })]);
  const pick = (s) => ({ pid: s.pid, user: s.user, db: s.db, app: s.app, state: s.state, waitType: s.waitType, queryMs: s.queryMs, xactMs: s.xactMs, blockedBy: s.blockedBy, sql: s.sql });
  const running = sessions.filter((s) => s.state === 'active');
  const flat = [];
  const walk = (n, head) => { for (const c of n.children) { flat.push({ blockingPid: head.pid, blockedPid: c.pid, blockedUser: c.user, blockedDb: c.db, waitMs: c.waitMs, lockWanted: c.lockWanted, blockedSql: c.sql, blockingUser: head.user, blockingState: head.state, blockingSql: head.sql }); walk(c, head); } };
  b.heads.forEach((h) => walk(h, h));
  return {
    instanceId: ctx.instance.id, activeQueries: running.slice(0, limit).map(pick),
    slowQueries: running.filter((s) => (s.queryMs ?? 0) > 5000).sort((a, c) => (c.queryMs ?? 0) - (a.queryMs ?? 0)).slice(0, limit).map(pick),
    idleInTransaction: sessions.filter((s) => s.state?.startsWith('idle in transaction') && (s.stateMs ?? 0) > 60_000).slice(0, limit).map(pick),
    blockedSessions: b.count, maxWaitMs: b.maxWaitMs, blocking: flat.slice(0, limit), headBlockers: b.heads.map((h) => ({ pid: h.pid, user: h.user, db: h.db, state: h.state, blockedCount: h.blockedCount, maxWaitMs: h.maxWaitMs, cycle: h.cycle === true, sql: h.sql })),
  };
});

export const inspectSchema = (args, ctx) => guard(async () => {
  const database = notTemplate(args.database);
  const cfg = ctx.instance.config;
  if (args.table !== undefined) {
    if (typeof args.schema !== 'string') throw new V.PgErr('invalid_input', 'schema');
    return { instanceId: ctx.instance.id, database, table: await M.describeTable(ctx, cfg, database, args.schema, args.table) };
  }
  if (args.schema !== undefined) {
    const o = await M.listSchemaObjects(ctx, cfg, database, args.schema);
    return { instanceId: ctx.instance.id, database, schema: args.schema, relations: o.relations.slice(0, 200), indexCount: o.indexes.length, functionCount: o.functions.length };
  }
  const [databases, schemas] = await Promise.all([M.listDatabases(ctx, cfg), M.listSchemas(ctx, cfg, database)]);
  const out = [];
  for (const name of schemas.slice(0, 30)) {
    const o = await M.listSchemaObjects(ctx, cfg, database, name);
    out.push({ name, relationCount: o.relations.length, relations: o.relations.slice(0, 50) });
  }
  return { instanceId: ctx.instance.id, database, databases, schemas: out };
});

export const runReadonlyQuery = (args, ctx) => guard(async () => {
  const database = notTemplate(args.database);
  // Toujours en lecture seule, quelle que soit la valeur de allowWriteQueries de l'instance.
  const r = await M.runQuery(ctx, ctx.instance.config, { database, sql: args.sql, readOnly: true, maxRows: V.MAX_MCP_ROWS });
  return { instanceId: ctx.instance.id, database, columns: r.columns, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated, ms: r.ms };
});

// Écriture (INSERT/UPDATE/DELETE/DDL) : exige l'opt-in explicite de l'instance (allowWriteQueries) ET confirm=true ; audité (empreinte seule).
export const runWriteQuery = (args, ctx) => guard(async () => {
  if (ctx.instance.config?.allowWriteQueries !== true) throw new V.PgErr('WRITE_DISABLED');
  if (args.confirm !== true) throw new V.PgErr('CONFIRM_REQUIRED');
  const database = notTemplate(args.database);
  try {
    const r = await M.runQuery(ctx, ctx.instance.config, { database, sql: args.sql, readOnly: false, maxRows: V.MAX_MCP_ROWS });
    await audit(ctx, ctx.instance, 'query.write', `${database}#${r.hash}`, 'ok', 'mcp');
    return { instanceId: ctx.instance.id, database, columns: r.columns, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated, ms: r.ms };
  } catch (e) { await audit(ctx, ctx.instance, 'query.write', database, e.code ?? 'error', 'mcp'); throw e; }
});

export const terminateSession = (args, ctx) => guard(async () => {
  const pid = V.checkPid(args.pid);
  try {
    const r = await M.terminateSession(ctx, ctx.instance.config, pid, pid);
    await audit(ctx, ctx.instance, 'session.terminate', String(pid), 'ok', 'mcp');
    return { instanceId: ctx.instance.id, pid, terminated: r.ok };
  } catch (e) { await audit(ctx, ctx.instance, 'session.terminate', String(pid), e.code ?? 'error', 'mcp'); throw e; }
});

// Sauvegarde asynchrone : renvoie le résultat si elle se termine en moins de WAIT_MS, sinon un `backupId` à suivre via get_backup_status.
export const backupDatabase = (args, ctx) => guard(async () => {
  const database = notTemplate(args.database);
  const instance = ctx.instance;
  if (!(args.storage ?? instance.config?.backupStorage)) throw new V.PgErr('NO_STORAGE');
  const caller = { role: ctx.principal?.role ?? null, ai: true }; // droits effectifs du dépôt appliqués par ctx.storage
  const { view, done } = backupJobs.start(ctx, {
    instanceId: instance.id, database,
    run: (jctx) => runBackup(jctx, instance, { ...args, database }, caller),
    onDone: (v) => audit(ctx, instance, 'backup', `${database}:${v.storage ?? '-'}`, v.status === 'done' ? 'ok' : v.error, 'mcp'),
  });
  return { instanceId: instance.id, ...summary(await backupJobs.waitFor(view.id, done)) };
});

export const getBackupStatus = (args, ctx) => guard(async () => {
  const instanceId = ctx.instance.id;
  if (args.backupId) {
    const v = await backupJobs.get(ctx, instanceId, String(args.backupId));
    if (!v) throw new V.PgErr('NOT_FOUND');
    return { instanceId, ...summary(v) };
  }
  return { instanceId, backups: (await backupJobs.list(ctx, instanceId)).map(summary) };
});

// Services internes de report-builder (déclarés `internal` : jamais exposés à /mcp ni au Co-Pilote).
export { reportExtract, reportIntrospect } from './report.js';
