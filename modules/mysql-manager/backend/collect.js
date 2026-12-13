// Collecte : serveur (détection MySQL/MariaDB), compteurs globaux, processlist, transactions InnoDB et verrous, réplication / Galera ;
// puis, à cadence lente (5 min), inventaire des bases et santé des tables. Un échec de la cible est un *résultat* (statut + code).
import { run, codeOf, detectEngine, preferReplicaSyntax } from './client.js';
import * as Q from './queries.js';
import { MyErr, redactSql, num, LONG_QUERY_SEC } from './validate.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const SLOW_MS = 300_000; // inventaire des bases, santé des tables : toutes les 5 min
const MIN_READS_FOR_CACHE_ALERT = 1000; // une instance quasi inactive ne déclenche pas d'alerte de cache
const LINK_CODES = new Set(['CONNECT', 'AUTH', 'TIMEOUT', 'TLS', 'CLOSED', 'INVALID_TARGET']);

const round1 = (n) => Math.round(n * 10) / 10;
const pct = (a, b) => (a !== null && b !== null && b > 0 ? round1((a / b) * 100) : null);
const wrap = (p) => p.then((r) => ({ ok: true, v: r.rows }), (e) => ({ ok: false, code: codeOf(e) }));
const kv = (rows, k = 'Variable_name', v = 'Value') => { const o = Object.create(null); for (const r of rows ?? []) o[r[k]] = r[v]; return o; };

// ── Arbre des blocages (bloqueur → bloqués) ─────────────────────────────────────────────────────────
/**
 * rows : [{ id, blockedBy:[id…], waitMs, … }] → { count, maxWaitMs, heads:[nœud avec children] }.
 * Un thread peut être bloqué par plusieurs autres : le premier est le parent, les autres sont conservés (`blockedByAll`). Tolère les cycles.
 */
export function buildBlockingTree(rows) {
  const by = new Map(rows.map((r) => [r.id, { ...r, children: [] }]));
  const parentId = (n) => { const p = (n.blockedBy ?? []).find((x) => x !== n.id && by.has(x)); return p ?? null; };
  const roots = [];
  for (const n of by.values()) { const p = parentId(n); if (p === null) roots.push(n); else by.get(p).children.push(n); }
  const seen = new Set();
  const walk = (n) => { if (seen.has(n.id)) return; seen.add(n.id); n.children.forEach(walk); };
  roots.forEach(walk);
  for (const start of [...by.values()].sort((a, b) => a.id - b.id)) {
    if (seen.has(start.id)) continue;
    const trail = new Set();
    let cur = start;
    while (!trail.has(cur.id)) { trail.add(cur.id); cur = by.get(parentId(cur)); }
    const parent = by.get(parentId(cur));
    parent.children = parent.children.filter((c) => c !== cur);
    cur.cycle = true; roots.push(cur); walk(cur);
  }
  const annotate = (n, depth = 0) => {
    let blocked = 0; let maxWait = 0;
    for (const c of n.children) { const a = annotate(c, depth + 1); blocked += 1 + a.blocked; maxWait = Math.max(maxWait, c.waitMs ?? 0, a.maxWait); }
    n.blockedCount = blocked; n.maxWaitMs = maxWait;
    if (depth >= 20) n.children = [];
    return { blocked, maxWait };
  };
  roots.forEach((r) => annotate(r));
  const heads = roots.filter((r) => r.children.length > 0).sort((a, b) => b.blockedCount - a.blockedCount);
  return { count: rows.filter((r) => (r.blockedBy ?? []).length > 0).length, maxWaitMs: heads.reduce((a, h) => Math.max(a, h.maxWaitMs), 0), heads };
}

const toNode = (n, redact = true) => ({
  id: n.id, blockedBy: n.blockedBy?.[0] ?? null, blockedByAll: n.blockedBy ?? [], waitMs: num(n.waitMs) ?? 0, xactSec: num(n.xactSec),
  rowsLocked: num(n.rowsLocked), rowsModified: num(n.rowsModified), user: n.user ?? null, host: n.host ?? null, db: n.db ?? null, state: n.state ?? null,
  sql: redact ? redactSql(n.info, 500) : (n.info ?? null), blockedCount: n.blockedCount, maxWaitMs: n.maxWaitMs, ...(n.cycle ? { cycle: true } : {}),
  children: n.children.map((c) => toNode(c, redact)),
});

/**
 * trx : lignes INNODB_TRX ; waits : paires { requesting, blocking } (ids de transactions) ou null si la vue est inaccessible ;
 * procs : lignes PROCESSLIST (pour l'utilisateur, l'hôte, la base). → { count, maxWaitMs, heads, waitingOrphans }
 * Une transaction en LOCK WAIT dont le bloqueur est inconnu (vue refusée) devient une racine « orpheline » comptée dans `count`.
 */
export function blockingFromRows(trx, waits, procs = [], { redact = true } = {}) {
  const procById = new Map(procs.map((p) => [num(p.id), p]));
  const byTrx = new Map(trx.map((t) => [String(t.trxId), t]));
  const blockers = new Map();
  for (const w of waits ?? []) {
    const a = byTrx.get(String(w.requesting)); const b = byTrx.get(String(w.blocking));
    const ta = num(a?.threadId); const tb = num(b?.threadId);
    if (ta === null || tb === null || ta === tb) continue;
    const list = blockers.get(ta) ?? [];
    if (!list.includes(tb)) list.push(tb);
    blockers.set(ta, list);
  }
  const rows = trx.filter((t) => num(t.threadId) !== null).map((t) => {
    const id = num(t.threadId); const p = procById.get(id);
    const waiting = String(t.state).toUpperCase() === 'LOCK WAIT';
    return {
      id, blockedBy: blockers.get(id) ?? [], waitMs: waiting ? (num(t.waitSec) ?? 0) * 1000 : 0, xactSec: num(t.xactSec), rowsLocked: t.rowsLocked, rowsModified: t.rowsModified,
      user: p?.user, host: p?.host, db: p?.db, state: waiting ? 'LOCK WAIT' : (t.state ?? null), info: t.info ?? p?.info, waiting,
    };
  });
  const tree = buildBlockingTree(rows);
  const orphans = rows.filter((r) => r.waiting && r.blockedBy.length === 0);
  const orphanNodes = orphans.map((r) => toNode({ ...r, children: [], blockedCount: 0, maxWaitMs: r.waitMs }, redact));
  return {
    count: tree.count + orphans.length, maxWaitMs: Math.max(tree.maxWaitMs, ...orphans.map((o) => o.waitMs), 0),
    heads: tree.heads.map((h) => toNode(h, redact)), waitingOrphans: orphanNodes,
  };
}

// ── Récupération brute ──────────────────────────────────────────────────────────────────────────────
export async function fetchFast(ctx, cfg) {
  return run(ctx, cfg, async ({ query, ownThreadIds }) => {
    const server = await wrap(query(Q.SERVER));
    const engine = server.ok ? detectEngine(server.v[0]) : null;
    const flavor = engine?.flavor ?? 'mysql';
    const [status, vars, procs, trx, waits] = await Promise.all([
      wrap(query(Q.STATUS)), wrap(query(Q.VARIABLES_Q)), wrap(query(Q.PROCESSLIST)), wrap(query(Q.TRX)), wrap(query(Q.lockWaits(flavor))),
    ]);
    // Réplication : syntaxe préférée selon la version, repli sur l'autre si le serveur la refuse (SYNTAX).
    let replica = { ok: true, v: [] };
    if (engine) {
      const preferNew = preferReplicaSyntax(engine);
      replica = await wrap(query(Q.replicaStatus(preferNew)));
      if (!replica.ok && replica.code === 'SYNTAX') replica = await wrap(query(Q.replicaStatusFallback(preferNew)));
    }
    return { server, engine, status, vars, procs, trx, waits, replica, own: ownThreadIds() };
  }, { timeoutMs: 8000 });
}

/** Données « lentes » (cache 5 min) : inventaire des bases et tables les plus volumineuses / fragmentées. */
export async function fetchSlow(ctx, cfg, st, { now, force = false } = {}) {
  const slow = st.slow;
  if (!force && slow.inv && now - slow.inv.at < SLOW_MS) return slow;
  const data = await run(ctx, cfg, async ({ query }) => ({
    databases: await wrap(query(Q.DATABASES, [], { timeoutMs: 20_000 })),
    bySize: await wrap(query(Q.TABLES_BY_SIZE, [], { timeoutMs: 20_000 })),
    byFree: await wrap(query(Q.TABLES_BY_FREE, [], { timeoutMs: 20_000 })),
  }), { timeoutMs: 20_000 });
  slow.inv = { at: now, data };
  return slow;
}

const tableRow = (r) => {
  const data = num(r.dataBytes) ?? 0; const index = num(r.indexBytes) ?? 0; const free = num(r.freeBytes) ?? 0;
  return { database: r.db, table: r.name, engine: r.engine ?? null, rows: num(r.tableRows), dataBytes: data, indexBytes: index, freeBytes: free, fragPct: data + index + free > 0 ? round1((free / (data + index + free)) * 100) : 0 };
};

const replicaOf = (rows) => {
  const r = rows?.[0];
  if (!r) return null;
  const pick = (...keys) => { for (const k of keys) if (r[k] !== undefined) return r[k]; return null; };
  const yes = (v) => (v === null ? null : String(v).toLowerCase() === 'yes');
  return {
    source: pick('Source_Host', 'Master_Host'), io: yes(pick('Replica_IO_Running', 'Slave_IO_Running')), sql: yes(pick('Replica_SQL_Running', 'Slave_SQL_Running')),
    lagSec: num(pick('Seconds_Behind_Source', 'Seconds_Behind_Master')), lastError: num(pick('Last_Errno', 'Last_SQL_Errno')) ? 'error' : null,
  };
};

// ── Construction du snapshot (pure, exportée pour les tests) ────────────────────────────────────────
export function buildSnapshot(raw, { prev = null, now = Date.now(), cfg = {}, slow = {} } = {}) {
  const sv = raw.server.ok ? raw.server.v[0] ?? null : null;
  const engine = raw.engine ?? null;
  const S = raw.status.ok ? kv(raw.status.v) : {};
  const V = raw.vars.ok ? kv(raw.vars.v) : {};
  const connWarn = Number(cfg.connectionsWarnPct) || 80;
  const blockWarnMs = (Number(cfg.blockWarnSec) || 10) * 1000;
  const cacheWarn = Number(cfg.cacheWarnPct) || 90;
  const dt = prev ? (now - prev.at) / 1000 : 0;
  const alerts = [];

  const connected = num(S.Threads_connected); const max = num(V.max_connections);
  const connections = raw.status.ok ? {
    connected, max, usedPct: pct(connected, max), running: num(S.Threads_running), abortedConnects: num(S.Aborted_connects), abortedClients: num(S.Aborted_clients), maxUsed: num(S.Max_used_connections),
  } : null;
  if (connections?.usedPct != null && connections.usedPct > connWarn) alerts.push({ kind: 'connections-high', id: 'connections', severity: connections.usedPct >= 95 ? 'critical' : 'warning', usedPct: connections.usedPct, connected, max, thresholdPct: connWarn });

  // Compteurs → débits (un compteur qui régresse = redémarrage du serveur : on ignore l'intervalle)
  const uptime = num(S.Uptime);
  const cnt = { questions: num(S.Questions), slow: num(S.Slow_queries), bin: num(S.Bytes_received), bout: num(S.Bytes_sent), reads: num(S.Innodb_buffer_pool_reads), reqs: num(S.Innodb_buffer_pool_read_requests) };
  const restarted = prev && uptime !== null && prev.uptime !== null && uptime < prev.uptime;
  const delta = (k) => (prev && !restarted && dt > 0 && cnt[k] !== null && prev.cnt?.[k] != null && cnt[k] >= prev.cnt[k] ? cnt[k] - prev.cnt[k] : null);
  const rate = (k) => { const d = delta(k); return d === null ? null : round1(d / dt); };
  const perf = { qps: rate('questions'), slowQueries: cnt.slow, slowPerSec: rate('slow'), questions: cnt.questions, bytesInPerSec: rate('bin'), bytesOutPerSec: rate('bout'), bytesReceived: cnt.bin, bytesSent: cnt.bout };

  // InnoDB : taux de succès cumulé (affichage) et sur la fenêtre récente (alerte)
  const hitCum = cnt.reqs !== null && cnt.reads !== null && cnt.reqs > 0 ? round1((1 - cnt.reads / cnt.reqs) * 100) : null;
  const dReq = delta('reqs'); const dRead = delta('reads');
  const hitRecent = dReq !== null && dRead !== null && dReq >= MIN_READS_FOR_CACHE_ALERT ? round1((1 - dRead / dReq) * 100) : null;
  const innodb = raw.status.ok ? {
    bufferPoolBytes: num(V.innodb_buffer_pool_size), pagesTotal: num(S.Innodb_buffer_pool_pages_total), pagesFree: num(S.Innodb_buffer_pool_pages_free), hitPct: hitCum, hitRecentPct: hitRecent,
  } : null;
  if (hitRecent !== null && hitRecent < cacheWarn) alerts.push({ kind: 'cache-low-hit-ratio', id: 'buffer-pool', severity: 'warning', hitPct: hitRecent, thresholdPct: cacheWarn });

  // Processus
  const own = new Set(raw.own ?? []);
  const procsAll = raw.procs.ok ? raw.procs.v.map((p) => ({ ...p, id: num(p.id), time: num(p.time) ?? 0 })).filter((p) => !own.has(p.id)) : [];
  const isSys = (p) => p.user === 'system user' || p.user === 'event_scheduler' || p.command === 'Daemon';
  const procs = procsAll.filter((p) => !isSys(p));
  const processes = raw.procs.ok ? {
    total: procs.length, active: procs.filter((p) => p.command !== 'Sleep').length,
    longRunning: procs.filter((p) => p.command === 'Query' && p.time > LONG_QUERY_SEC).length,
  } : null;

  // Verrous
  let blocking = null;
  if (raw.trx.ok) {
    blocking = blockingFromRows(raw.trx.v, raw.waits.ok ? raw.waits.v : null, procsAll);
    for (const h of blocking.heads) {
      if (h.maxWaitMs >= blockWarnMs) alerts.push({ kind: 'locks-blocking', id: String(h.id), severity: 'warning', blockingThread: h.id, blocked: h.blockedCount, maxWaitMs: h.maxWaitMs, user: h.user, db: h.db, sql: h.sql });
    }
    for (const o of blocking.waitingOrphans) {
      if (o.waitMs >= blockWarnMs) alerts.push({ kind: 'locks-blocking', id: `w${o.id}`, severity: 'warning', blockingThread: null, blocked: 1, maxWaitMs: o.waitMs, user: o.user, db: o.db, sql: o.sql });
    }
  }

  // Inventaire (cadence lente)
  const inv = slow.inv?.data;
  const databases = inv?.databases?.ok ? inv.databases.v.map((d) => {
    const data = num(d.dataBytes) ?? 0; const index = num(d.indexBytes) ?? 0; const free = num(d.freeBytes) ?? 0;
    return { name: d.name, charset: d.charset, tables: num(d.tables) ?? 0, dataBytes: data, indexBytes: index, freeBytes: free, sizeBytes: data + index, fragPct: data + index + free > 0 ? round1((free / (data + index + free)) * 100) : 0, engines: String(d.engines ?? '').split(',').filter(Boolean) };
  }) : null;
  const totals = {
    sizeBytes: databases ? databases.reduce((a, d) => a + d.sizeBytes, 0) : null, dataBytes: databases ? databases.reduce((a, d) => a + d.dataBytes, 0) : null,
    indexBytes: databases ? databases.reduce((a, d) => a + d.indexBytes, 0) : null, freeBytes: databases ? databases.reduce((a, d) => a + d.freeBytes, 0) : null,
    qps: perf.qps, hitPct: hitCum,
  };
  const maintenance = inv ? {
    at: new Date(slow.inv.at).toISOString(),
    topSize: inv.bySize?.ok ? inv.bySize.v.map(tableRow) : [], topFragmented: inv.byFree?.ok ? inv.byFree.v.map(tableRow) : [],
    errors: ['databases', 'bySize', 'byFree'].filter((k) => inv[k] && !inv[k].ok).map((k) => ({ section: k, code: inv[k].code })),
  } : null;

  // Réplication / Galera
  const replication = raw.replica.ok ? replicaOf(raw.replica.v) : null;
  const galera = S.wsrep_cluster_size !== undefined ? { size: num(S.wsrep_cluster_size), state: S.wsrep_local_state_comment ?? null, ready: String(S.wsrep_ready).toUpperCase() === 'ON', clusterStatus: S.wsrep_cluster_status ?? null } : null;

  const unavailable = ['server', 'status', 'procs', 'trx'].filter((k) => !raw[k].ok).map((k) => ({ section: k === 'procs' ? 'processes' : k, code: raw[k].code }));
  if (raw.trx.ok && !raw.waits.ok) unavailable.push({ section: 'lockWaits', code: raw.waits.code });
  if (!raw.replica.ok && raw.replica.code !== 'SYNTAX') unavailable.push({ section: 'replication', code: raw.replica.code });
  if (inv && !inv.databases.ok) unavailable.push({ section: 'databases', code: inv.databases.code });
  const status = !sv || !raw.status.ok ? 'degraded' : alerts.length ? 'degraded' : 'ok';
  return {
    snapshot: {
      ts: new Date(now).toISOString(), status, ...(!sv ? { error: raw.server.code ?? 'error' } : {}),
      flavor: engine?.flavor ?? null, engineLabel: engine?.label ?? null, version: engine?.version ?? null, versionNumber: engine?.versionNumber ?? null, major: engine?.major ?? null,
      hostname: sv?.hostname ?? null, readOnly: sv ? Number(sv.readOnly) === 1 : null, uptimeSec: uptime,
      connections, perf, innodb, processes, blocking, databases, totals, maintenance, replication, galera, alerts, unavailable,
    },
    next: { at: now, uptime, cnt },
  };
}

// ── Alertes sur transitions ─────────────────────────────────────────────────────────────────────────
const RECOVERY = { 'connections-high': 'connections-recovered', 'locks-blocking': 'locks-cleared', 'cache-low-hit-ratio': 'cache-recovered' };

function emitTransitions(ctx, inst, st, snapshot) {
  const now = new Set(snapshot.alerts.map((a) => `${a.kind}|${a.id}`));
  for (const a of snapshot.alerts) {
    const key = `${a.kind}|${a.id}`;
    if (st.active.has(key)) continue;
    const { kind, severity, id, ...rest } = a;
    ctx.events.emit(`mysql-manager.${kind}`, rest, { instanceId: inst.id, severity });
  }
  for (const key of st.active) {
    if (now.has(key)) continue;
    const i = key.indexOf('|');
    const kind = key.slice(0, i); const id = key.slice(i + 1);
    const rec = RECOVERY[kind];
    if (rec) ctx.events.emit(`mysql-manager.${rec}`, { id }, { instanceId: inst.id, severity: 'info' });
  }
  st.active = now;
}

/** `pollingIntervalSec` : tick scheduler fixe (5 s) ; on saute les ticks trop rapprochés. */
export async function collect(instance, ctx, { force = false, forceSlow = false } = {}) {
  const cfg = instance.config ?? {};
  const st = stateOf(instance.id);
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 30, 10), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  st.lastAt = now;

  let built;
  try {
    const raw = await fetchFast(ctx, cfg);
    // Le bloc « serveur » échoue pour une cause de connexion : cible injoignable → chemin d'échec (degraded → down), pas un snapshot vide.
    if (!raw.server.ok && LINK_CODES.has(raw.server.code)) throw new MyErr(raw.server.code);
    let slow = st.slow;
    try { slow = await fetchSlow(ctx, cfg, st, { now, force: forceSlow }); } catch { /* inventaire indisponible : on garde le dernier */ }
    built = buildSnapshot(raw, { prev: st.prev, now, cfg, slow });
  } catch (e) {
    const code = e instanceof MyErr ? e.code : codeOf(e);
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    const snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code, alerts: st.snapshot?.alerts ?? [] };
    st.snapshot = snapshot;
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('mysql-manager.down', { error: code }, { instanceId: instance.id, severity: 'critical' });
    st.prevStatus = status;
    await persistSnapshot(ctx, instance.id, snapshot, { ts: snapshot.ts, status });
    return { status };
  }

  const { snapshot, next } = built;
  st.failures = 0;
  st.prev = next ?? st.prev;
  st.snapshot = snapshot;
  if (st.prevStatus === 'down') ctx.events.emit('mysql-manager.recovered', {}, { instanceId: instance.id, severity: 'info' });
  st.prevStatus = snapshot.status;
  emitTransitions(ctx, instance, st, snapshot);
  const c = snapshot.connections;
  const sample = {
    ts: snapshot.ts, status: snapshot.status, connections: c?.connected ?? null, running: c?.running ?? null, qps: snapshot.perf.qps, hitPct: snapshot.innodb?.hitPct ?? null,
    blocked: snapshot.blocking?.count ?? null, sizeBytes: snapshot.totals.sizeBytes,
  };
  pushSample(instance.id, sample);
  ctx.events.emit('mysql-manager.metrics', { status: snapshot.status, connections: sample.connections, usedPct: c?.usedPct ?? null, hitPct: sample.hitPct, blocked: sample.blocked, qps: sample.qps }, { instanceId: instance.id, severity: 'info' });
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  return { status: snapshot.status };
}
