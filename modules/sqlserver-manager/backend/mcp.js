// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages. Seul outil mutant : kill_session (destructive,
// refusé tant que readOnlyMode n'est pas explicitement false). Maintenance d'index et démarrage de job ne sont pas exposés à l'IA.
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import { assertWritable } from './routes.js';
import * as M from './maintenance.js';
import * as V from './validate.js';
import { runBackup } from './backup.js';
import { backupJobs, summary } from './backupJobs.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const notSystem = (name) => { if (V.SYSTEM_DBS.has(V.checkDbName(name).toLowerCase())) throw new V.SqlErr('FORBIDDEN'); return name; };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { force: true });
  return loadLatest(ctx, ctx.instance.id);
}

export const getInstanceHealth = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  if (!s) return { instanceId: ctx.instance.id, status: 'unknown' };
  const dbs = (s.databases ?? []).slice(0, 100).map((d) => ({ name: d.name, state: d.state, recovery: d.recovery, dataMb: d.dataMb, logMb: d.logMb, dataUsedPct: d.dataUsedPct, logUsedPct: d.logUsedPct, lastFullBackup: d.backup?.full ?? null, lastDiffBackup: d.backup?.diff ?? null, lastLogBackup: d.backup?.log ?? null, fullBackupOverdue: d.fullOverdue }));
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, readOnlyMode: ctx.instance.config?.readOnlyMode !== false, status: s.status, error: s.error ?? undefined,
    version: s.version, edition: s.edition, productVersion: s.productVersion, uptimeSec: s.uptimeSec, cpu: s.cpu, memory: s.memory, pageLifeExpectancySec: s.ple,
    batchRequestsPerSec: s.batchPerSec, userConnections: s.connections, sessions: s.sessions, blockedSessions: s.blocking?.count ?? null,
    databases: dbs, overdueBackups: dbs.filter((d) => d.fullBackupOverdue).map((d) => d.name), agent: s.agent ? { available: s.agent.available, state: s.agent.state, failedJobs: s.agent.failed } : null,
    alerts: s.alerts, unavailable: s.unavailable,
  };
});

export const checkBlockingSessions = (_args, ctx) => guard(async () => {
  const b = await M.liveBlocking(ctx, ctx.instance.config, { redact: true });
  return {
    instanceId: ctx.instance.id, blockedSessions: b.count, maxWaitMs: b.maxWaitMs,
    headBlockers: b.heads.map((h) => ({ spid: h.spid, login: h.login, host: h.host, app: h.app, db: h.db, status: h.status, openTransactions: h.openTran, blockedCount: h.blockedCount, maxWaitMs: h.maxWaitMs, cycle: h.cycle === true, sql: h.sql })),
    tree: b.heads,
  };
});

export const getIndexFragmentation = (args, ctx) => guard(async () => {
  const database = notSystem(args.databaseName);
  const thresholdPct = V.clampInt(args.thresholdPct, 1, 100, 20);
  const indexes = await M.listFragmentation(ctx, ctx.instance.config, database, { minPct: thresholdPct, minPages: V.clampInt(args.minPages, 0, 10_000_000, 100), limit: V.clampInt(args.limit, 1, 200, 50) });
  return { instanceId: ctx.instance.id, database, thresholdPct, count: indexes.length, indexes };
});

export const getFailedJobs = (args, ctx) => guard(async () => {
  const sinceHours = V.clampInt(args.sinceHours, 1, 24 * 90, 24);
  const st = stateOf(ctx.instance.id);
  if (st.snapshot?.agent && st.snapshot.agent.available === false) return { instanceId: ctx.instance.id, agentAvailable: false, sinceHours, failures: [] };
  return { instanceId: ctx.instance.id, agentAvailable: true, sinceHours, failures: await M.failedJobs(ctx, ctx.instance.config, sinceHours) };
});

export const runReadonlySelect = (args, ctx) => guard(async () => {
  const database = notSystem(args.databaseName);
  // Toujours en lecture seule, quelle que soit la valeur de readOnlyMode de l'instance.
  const r = await M.runQuery(ctx, ctx.instance.config, { database, sql: args.query, readOnly: true, maxRows: V.MAX_MCP_ROWS });
  return { instanceId: ctx.instance.id, database, columns: r.columns, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated, ms: r.ms };
});

// Écriture T-SQL : exige readOnlyMode=false sur l'instance ET confirm=true ; audité (empreinte seule).
export const runWriteQuery = (args, ctx) => guard(async () => {
  assertWritable(ctx.instance);
  if (args.confirm !== true) throw new V.SqlErr('CONFIRM_REQUIRED');
  const database = notSystem(args.databaseName);
  try {
    const r = await M.runQuery(ctx, ctx.instance.config, { database, sql: args.query, readOnly: false, maxRows: V.MAX_MCP_ROWS });
    await audit(ctx, ctx.instance, 'query.write', `${database}#${r.hash}`, 'ok', 'mcp');
    return { instanceId: ctx.instance.id, database, columns: r.columns, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated, ms: r.ms };
  } catch (e) { await audit(ctx, ctx.instance, 'query.write', database, e.code ?? 'error', 'mcp'); throw e; }
});

export const killSession = (args, ctx) => guard(async () => {
  const target = String(args.spid);
  try {
    assertWritable(ctx.instance);
    const r = await M.killSession(ctx, ctx.instance.config, args.spid, args.spid);
    await audit(ctx, ctx.instance, 'mcp.session.kill', target, 'ok');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.session.kill', target, e.code ?? 'error'); throw e; }
});

// Sauvegarde native écrite sur le serveur SQL (pas de copie vers le stockage système). Non mutante pour la base : autorisée même en readOnlyMode.
export const backupDatabase = (args, ctx) => guard(async () => {
  const database = notSystem(args.database);
  const instance = ctx.instance;
  const { view, done } = backupJobs.start(ctx, {
    instanceId: instance.id, database,
    run: (jctx) => runBackup(jctx, instance.config, { database, path: args.path }),
    onDone: (v) => audit(ctx, instance, 'mcp.backup', database, v.status === 'done' ? 'ok' : v.error),
  });
  return { instanceId: instance.id, ...summary(await backupJobs.waitFor(view.id, done)) };
});

export const getBackupStatus = (args, ctx) => guard(async () => {
  const instanceId = ctx.instance.id;
  if (args.backupId) {
    const v = await backupJobs.get(ctx, instanceId, String(args.backupId));
    if (!v) throw new V.SqlErr('NOT_FOUND');
    return { instanceId, ...summary(v) };
  }
  return { instanceId, backups: (await backupJobs.list(ctx, instanceId)).map(summary) };
});

// Services internes de report-builder (déclarés `internal` : jamais exposés à /mcp ni au Co-Pilote).
export { reportExtract, reportIntrospect } from './report.js';
