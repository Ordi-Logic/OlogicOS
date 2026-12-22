// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages. SQL toujours masqué (littéraux) avant exposition.
// Seul `mysql_manager_kill_process` modifie quelque chose (destructive : validation humaine côté Co-Pilote) ; il est audité.
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as M from './maintenance.js';
import * as V from './validate.js';
import { runBackup } from './backup.js';
import { backupJobs, summary } from './backupJobs.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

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
    engine: s.engineLabel, flavor: s.flavor, version: s.versionNumber, hostname: s.hostname, readOnly: s.readOnly, uptimeSec: s.uptimeSec,
    connections: s.connections ? { connected: s.connections.connected, max: s.connections.max, usedPct: s.connections.usedPct, running: s.connections.running, abortedConnects: s.connections.abortedConnects, abortedClients: s.connections.abortedClients } : null,
    queriesPerSec: s.perf?.qps ?? null, slowQueriesTotal: s.perf?.slowQueries ?? null, innodbBufferPoolHitPct: s.innodb?.hitPct ?? null, innodbBufferPoolHitRecentPct: s.innodb?.hitRecentPct ?? null,
    totalSizeBytes: s.totals?.sizeBytes ?? null, databases: (s.databases ?? []).slice(0, 100).map((d) => ({ name: d.name, sizeBytes: d.sizeBytes, tables: d.tables, fragPct: d.fragPct, charset: d.charset, engines: d.engines })),
    replication: s.replication, galera: s.galera, blockedTransactions: s.blocking?.count ?? null, alerts: s.alerts, unavailable: s.unavailable,
  };
});

export const getActiveProcessesAndLocks = (args, ctx) => guard(async () => {
  const limit = V.clampInt(args.limit, 1, 100, 50);
  const [sessions, b] = await Promise.all([M.listSessions(ctx, ctx.instance.config, { redact: true }), M.liveBlocking(ctx, ctx.instance.config, { redact: true })]);
  const pick = (s) => ({ id: s.id, user: s.user, db: s.db, command: s.command, state: s.state, timeSec: s.time, sql: s.sql });
  const running = sessions.filter((s) => s.active && !s.system);
  const flat = [];
  const walk = (n, head) => { for (const c of n.children) { flat.push({ blockingThread: head.id, blockedThread: c.id, blockedUser: c.user, blockedDb: c.db, waitMs: c.waitMs, blockedSql: c.sql, blockingUser: head.user, blockingSql: head.sql }); walk(c, head); } };
  b.heads.forEach((h) => walk(h, h));
  return {
    instanceId: ctx.instance.id, activeProcesses: running.slice(0, limit).map(pick),
    slowQueries: running.filter((s) => s.long).sort((a, c) => c.time - a.time).slice(0, limit).map(pick),
    blockedTransactions: b.count, maxWaitMs: b.maxWaitMs, blocking: flat.slice(0, limit),
    headBlockers: b.heads.map((h) => ({ id: h.id, user: h.user, db: h.db, state: h.state, blockedCount: h.blockedCount, maxWaitMs: h.maxWaitMs, cycle: h.cycle === true, sql: h.sql })),
    waitingWithoutKnownBlocker: b.waitingOrphans.map((o) => ({ id: o.id, user: o.user, db: o.db, waitMs: o.waitMs, sql: o.sql })),
  };
});

export const inspectSchema = (args, ctx) => guard(async () => {
  const cfg = ctx.instance.config;
  if (args.database === undefined) {
    return { instanceId: ctx.instance.id, databases: await M.listDatabases(ctx, cfg) };
  }
  const database = V.checkDbName(args.database);
  if (args.table !== undefined) return { instanceId: ctx.instance.id, database, table: await M.describeTable(ctx, cfg, database, args.table) };
  const o = await M.listObjects(ctx, cfg, database);
  return { instanceId: ctx.instance.id, database, charset: o.charset, tables: o.tables.slice(0, 200), viewCount: o.views.length, views: o.views.slice(0, 100).map((v) => v.name), routines: o.routines.slice(0, 100) };
});

export const runReadonlyQuery = (args, ctx) => guard(async () => {
  const database = V.checkDbName(args.database);
  // Toujours en lecture seule, quelle que soit la valeur de allowWriteQueries de l'instance.
  const r = await M.runQuery(ctx, ctx.instance.config, { database, sql: args.sql, readOnly: true, maxRows: V.MAX_MCP_ROWS });
  return { instanceId: ctx.instance.id, database, columns: r.columns, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated, ms: r.ms };
});

// Écriture (INSERT/UPDATE/DELETE/DDL) : opt-in explicite de l'instance (allowWriteQueries) ET confirm=true ; audité (empreinte seule).
export const runWriteQuery = (args, ctx) => guard(async () => {
  if (ctx.instance.config?.allowWriteQueries !== true) throw new V.MyErr('WRITE_DISABLED');
  if (args.confirm !== true) throw new V.MyErr('CONFIRM_REQUIRED');
  const database = V.checkDbName(args.database);
  try {
    const r = await M.runQuery(ctx, ctx.instance.config, { database, sql: args.sql, readOnly: false, maxRows: V.MAX_MCP_ROWS });
    await audit(ctx, ctx.instance, 'query.write', `${database}#${r.hash}`, 'ok', 'mcp');
    return { instanceId: ctx.instance.id, database, columns: r.columns, rows: r.rows, rowCount: r.rows.length, affectedRows: r.affectedRows, truncated: r.truncated, ms: r.ms };
  } catch (e) { await audit(ctx, ctx.instance, 'query.write', database, e.code ?? 'error', 'mcp'); throw e; }
});

export const killProcess = (args, ctx) => guard(async () => {
  const id = V.checkThreadId(args.processId);
  const type = args.killType;
  const action = type === 'connection' ? 'process.kill-connection' : 'process.kill-query';
  try {
    const r = await M.killProcess(ctx, ctx.instance.config, id, id, type);
    await audit(ctx, ctx.instance, action, String(id), 'ok', 'mcp');
    return { instanceId: ctx.instance.id, processId: id, killType: type, killed: r.ok };
  } catch (e) { await audit(ctx, ctx.instance, action, String(id), e.code ?? 'error', 'mcp'); throw e; }
});

// Services internes de report-builder (déclarés `internal` : jamais exposés à /mcp ni au Co-Pilote).
export { reportExtract, reportIntrospect } from './report.js';

// Sauvegarde asynchrone : renvoie le résultat si elle se termine en moins de WAIT_MS, sinon un `backupId` à suivre via get_backup_status.
export const backupDatabase = (args, ctx) => guard(async () => {
  const database = V.checkDbName(args.database);
  const instance = ctx.instance;
  if (!(args.storage ?? instance.config?.backupStorage)) throw new V.MyErr('NO_STORAGE');
  const caller = { role: ctx.principal?.role ?? null, ai: true }; // droits effectifs du dépôt appliqués par ctx.storage
  const flavor = stateOf(instance.id).snapshot?.flavor ?? 'mysql';
  const { view, done } = backupJobs.start(ctx, {
    instanceId: instance.id, database,
    run: (jctx) => runBackup(jctx, instance, { ...args, database, flavor }, caller),
    onDone: (v) => audit(ctx, instance, 'backup', `${database}:${v.storage ?? '-'}`, v.status === 'done' ? 'ok' : v.error, 'mcp'),
  });
  return { instanceId: instance.id, ...summary(await backupJobs.waitFor(view.id, done)) };
});

export const getBackupStatus = (args, ctx) => guard(async () => {
  const instanceId = ctx.instance.id;
  if (args.backupId) {
    const v = await backupJobs.get(ctx, instanceId, String(args.backupId));
    if (!v) throw new V.MyErr('NOT_FOUND');
    return { instanceId, ...summary(v) };
  }
  return { instanceId, backups: (await backupJobs.list(ctx, instanceId)).map(summary) };
});
