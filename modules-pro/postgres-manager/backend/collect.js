// Collecte : serveur, connexions, bases (pg_stat_database), verrous bloquants, réplication ; puis (cadence lente) extensions,
// tables à fort taux de lignes mortes et index inutilisés par base. Un échec de la cible est un *résultat* (statut + code).
import { run, codeOf } from './client.js';
import * as Q from './queries.js';
import { PgErr, TEMPLATE_DBS, redactSql, num } from './validate.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const SLOW_MS = 300_000; // extensions, tables, index : un pool par base → toutes les 5 min
const MAX_SLOW_DBS = 10;
const MIN_BLOCKS_FOR_CACHE_ALERT = 1000; // une base quasi inactive ne déclenche pas d'alerte de cache
const LINK_CODES = new Set(['CONNECT', 'AUTH', 'TIMEOUT', 'TLS', 'CLOSED', 'INVALID_TARGET']);

const round1 = (n) => Math.round(n * 10) / 10;
const pct = (a, b) => (a !== null && b !== null && b > 0 ? round1((a / b) * 100) : null);
const wrap = (p) => p.then((r) => ({ ok: true, v: r.rows }), (e) => ({ ok: false, code: codeOf(e) }));
const iso = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null);
const shortVersion = (v) => { const m = /^PostgreSQL\s+(\S+)/.exec(String(v ?? '')); return m ? `PostgreSQL ${m[1]}` : (String(v ?? '').split(/\s+on\s+/)[0] || null); };

// ── Arbre des blocages ──────────────────────────────────────────────────────────────────────────────
/**
 * rows : [{ pid, blockedBy:[pid…], waitMs, … }] → { count, maxWaitMs, heads:[nœud avec children] }.
 * Un backend peut être bloqué par plusieurs autres : le premier de pg_blocking_pids() est le parent, les autres sont conservés (`blockedByAll`).
 * Tolère les cycles (deadlock avant détection).
 */
export function buildBlockingTree(rows) {
  const by = new Map(rows.map((r) => [r.pid, { ...r, children: [] }]));
  const parentId = (n) => { const p = (n.blockedBy ?? []).find((x) => x !== n.pid && by.has(x)); return p ?? null; };
  const roots = [];
  for (const n of by.values()) { const p = parentId(n); if (p === null) roots.push(n); else by.get(p).children.push(n); }
  const seen = new Set();
  const walk = (n) => { if (seen.has(n.pid)) return; seen.add(n.pid); n.children.forEach(walk); };
  roots.forEach(walk);
  for (const start of [...by.values()].sort((a, b) => a.pid - b.pid)) {
    if (seen.has(start.pid)) continue;
    // `start` est dans un cycle ou suspendu à un cycle : on remonte jusqu'à un nœud déjà rencontré et on le détache.
    const trail = new Set();
    let cur = start;
    while (!trail.has(cur.pid)) { trail.add(cur.pid); cur = by.get(parentId(cur)); }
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
  pid: n.pid, blockedBy: n.blockedBy?.[0] ?? null, blockedByAll: n.blockedBy ?? [], waitType: n.waitType ?? null, lockWanted: n.lockWanted ?? null, waitMs: num(n.waitMs) ?? 0,
  xactMs: num(n.xactMs), db: n.db ?? null, user: n.user ?? null, host: n.host ?? null, app: n.app ?? null, state: n.state ?? null,
  sql: redact ? redactSql(n.sqlText, 500) : (n.sqlText ?? null), blockedCount: n.blockedCount, maxWaitMs: n.maxWaitMs, ...(n.cycle ? { cycle: true } : {}),
  children: n.children.map((c) => toNode(c, redact)),
});

/** Lecture brute des blocages (collecte, route, outil MCP). `redact:false` conserve le SQL complet (UI opérateur). */
export function blockingFromRows(rows, { redact = true } = {}) {
  const t = buildBlockingTree(rows.map((r) => ({ ...r, pid: num(r.pid), blockedBy: (r.blockedBy ?? []).map(Number), waitMs: num(r.waitMs) ?? 0 })));
  return { count: t.count, maxWaitMs: t.maxWaitMs, heads: t.heads.map((h) => toNode(h, redact)) };
}

// ── Récupération brute ──────────────────────────────────────────────────────────────────────────────
export async function fetchFast(ctx, cfg) {
  return run(ctx, cfg, async ({ query }) => {
    const [server, connections, blocking, databases, replicas, standby] = await Promise.all([
      wrap(query(Q.SERVER)), wrap(query(Q.CONNECTIONS)), wrap(query(Q.BLOCKING)), wrap(query(Q.DATABASES)), wrap(query(Q.REPLICAS)), wrap(query(Q.STANDBY)),
    ]);
    return { server, connections, blocking, databases, replicas, standby };
  }, { timeoutMs: 8000 });
}

/** Données « lentes » par base (cache 5 min) : extensions, tables (lignes mortes / taille), index inutilisés. Séquentiel, borné. */
export async function fetchSlow(ctx, cfg, st, { raw, now, force = false } = {}) {
  const slow = st.slow;
  if (!force && slow.perDb && now - slow.perDb.at < SLOW_MS) return slow;
  const names = raw?.databases?.ok ? raw.databases.v.filter((d) => d.sizeBytes !== null && !TEMPLATE_DBS.has(d.name)).slice(0, MAX_SLOW_DBS).map((d) => d.name) : [];
  const data = {};
  for (const name of names) {
    try {
      data[name] = await run(ctx, cfg, async ({ query }) => ({
        extensions: await wrap(query(Q.EXTENSIONS)), byDead: await wrap(query(Q.TABLES_BY_DEAD)), bySize: await wrap(query(Q.TABLES_BY_SIZE)), unused: await wrap(query(Q.UNUSED_INDEXES)),
      }), { database: name, timeoutMs: 10_000 });
    } catch (e) { data[name] = { error: codeOf(e) }; }
  }
  slow.perDb = { at: now, data };
  return slow;
}

const tableRow = (database, r) => {
  const live = num(r.live) ?? 0; const dead = num(r.dead) ?? 0;
  return {
    database, schema: r.schema, table: r.table, live, dead, bloatPct: live + dead > 0 ? round1((dead / (live + dead)) * 100) : 0,
    totalBytes: num(r.totalBytes), tableBytes: num(r.tableBytes),
    lastVacuum: iso(r.lastVacuum), lastAutovacuum: iso(r.lastAutovacuum), lastAnalyze: iso(r.lastAnalyze), lastAutoanalyze: iso(r.lastAutoanalyze),
  };
};

// ── Construction du snapshot (pure, exportée pour les tests) ────────────────────────────────────────
export function buildSnapshot(raw, { prev = null, now = Date.now(), cfg = {}, slow = {} } = {}) {
  const sv = raw.server.ok ? raw.server.v[0] ?? null : null;
  const cn = raw.connections.ok ? raw.connections.v[0] ?? null : null;
  const connWarn = Number(cfg.connectionsWarnPct) || 80;
  const blockWarnMs = (Number(cfg.blockWarnSec) || 10) * 1000;
  const cacheWarn = Number(cfg.cacheWarnPct) || 90;
  const dt = prev ? (now - prev.at) / 1000 : 0;
  const alerts = [];

  const inRecovery = sv ? sv.inRecovery === true : null;
  const maxConnections = num(sv?.maxConnections);
  const connections = cn ? {
    total: num(cn.total) ?? 0, active: num(cn.active) ?? 0, idle: num(cn.idle) ?? 0, idleInTx: num(cn.idleInTx) ?? 0, waiting: num(cn.waiting) ?? 0,
    longRunning: num(cn.longRunning) ?? 0, idleInTxLong: num(cn.idleInTxLong) ?? 0, max: maxConnections, usedPct: pct(num(cn.total), maxConnections),
  } : null;
  if (connections?.usedPct != null && connections.usedPct > connWarn) alerts.push({ kind: 'connections-high', id: 'connections', severity: connections.usedPct >= 95 ? 'critical' : 'warning', usedPct: connections.usedPct, total: connections.total, max: maxConnections, thresholdPct: connWarn });

  let blocking = null;
  if (raw.blocking.ok) {
    blocking = blockingFromRows(raw.blocking.v);
    for (const h of blocking.heads) {
      if (h.maxWaitMs >= blockWarnMs) alerts.push({ kind: 'locks-blocking', id: String(h.pid), severity: 'warning', blockingPid: h.pid, blocked: h.blockedCount, maxWaitMs: h.maxWaitMs, user: h.user, db: h.db, sql: h.sql });
    }
  }

  // Bases : cumulés (affichage) + deltas depuis le tick précédent (alerte de cache, tx/s)
  const databases = [];
  const counters = Object.create(null);
  let hitSum = 0; let readSum = 0; let sizeSum = 0; let txDelta = 0; let txValid = false;
  const perDb = slow.perDb?.data ?? {};
  for (const d of raw.databases.ok ? raw.databases.v : []) {
    const hit = num(d.blksHit); const read = num(d.blksRead); const commits = num(d.commits) ?? 0; const rollbacks = num(d.rollbacks) ?? 0;
    const size = num(d.sizeBytes);
    counters[d.name] = { hit, read, tx: commits + rollbacks };
    if (hit !== null && read !== null) { hitSum += hit; readSum += read; }
    if (size !== null) sizeSum += size;
    const p = prev?.dbs?.[d.name];
    let cacheDelta = null; let blocksDelta = 0;
    if (p && hit !== null && read !== null && p.hit !== null && p.read !== null && hit >= p.hit && read >= p.read) {
      blocksDelta = (hit - p.hit) + (read - p.read);
      if (blocksDelta >= MIN_BLOCKS_FOR_CACHE_ALERT) cacheDelta = round1(((hit - p.hit) / blocksDelta) * 100);
    }
    if (p && dt > 0 && commits + rollbacks >= p.tx) { txDelta += commits + rollbacks - p.tx; txValid = true; }
    const slowDb = perDb[d.name];
    databases.push({
      name: d.name, sizeBytes: size, connections: num(d.connections) ?? 0, commits, rollbacks, deadlocks: num(d.deadlocks) ?? 0, tempFiles: num(d.tempFiles) ?? 0, tempBytes: num(d.tempBytes) ?? 0,
      cacheHitPct: hit !== null && read !== null ? pct(hit, hit + read) : null, cacheHitRecentPct: cacheDelta,
      extensions: slowDb?.extensions?.ok ? slowDb.extensions.v.map((e) => ({ name: e.name, version: e.version })) : null,
    });
    if (cacheDelta !== null && cacheDelta < cacheWarn) alerts.push({ kind: 'cache-low-hit-ratio', id: d.name, severity: 'warning', db: d.name, hitPct: cacheDelta, thresholdPct: cacheWarn });
  }
  const txPerSec = txValid && dt > 0 ? round1(txDelta / dt) : null;

  // Réplication
  let replication = null;
  if (sv && inRecovery !== null) {
    if (inRecovery) {
      const s = raw.standby.ok ? raw.standby.v[0] : null;
      replication = { role: 'standby', receiverStatus: s?.receiverStatus ?? null, lagBytes: num(s?.lagBytes), replayDelayMs: num(s?.replayDelayMs), replicas: [] };
    } else {
      replication = { role: 'primary', replicas: raw.replicas.ok ? raw.replicas.v.map((r) => ({ name: r.name, addr: r.addr, state: r.state, syncState: r.syncState, lagBytes: num(r.lagBytes), replayLagMs: num(r.replayLagMs) })) : [] };
    }
  }

  // Maintenance (cadence lente) : agrégat sur les bases collectées
  let maintenance = null;
  if (slow.perDb) {
    const byDead = []; const bySize = []; const unused = []; const errors = [];
    for (const [name, d] of Object.entries(perDb)) {
      if (d.error) { errors.push({ database: name, code: d.error }); continue; }
      if (d.byDead?.ok) byDead.push(...d.byDead.v.map((r) => tableRow(name, r)));
      if (d.bySize?.ok) bySize.push(...d.bySize.v.map((r) => tableRow(name, r)));
      if (d.unused?.ok) unused.push(...d.unused.v.map((r) => ({ database: name, schema: r.schema, table: r.table, index: r.index, bytes: num(r.bytes) })));
    }
    maintenance = {
      at: new Date(slow.perDb.at).toISOString(),
      topDead: byDead.filter((t) => t.dead > 0).sort((a, b) => b.dead - a.dead).slice(0, 25),
      topSize: bySize.sort((a, b) => (b.totalBytes ?? 0) - (a.totalBytes ?? 0)).slice(0, 25),
      unusedIndexes: unused.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)).slice(0, 25),
      errors,
    };
  }

  const unavailable = ['server', 'connections', 'blocking', 'databases'].filter((k) => !raw[k].ok).map((k) => ({ section: k, code: raw[k].code }));
  const status = !sv ? 'degraded' : alerts.length ? 'degraded' : 'ok';
  const major = num(sv?.versionNum) !== null ? Math.floor(num(sv.versionNum) / 10000) : null;
  return {
    snapshot: {
      ts: new Date(now).toISOString(), status, ...(!sv ? { error: raw.server.code ?? 'error' } : {}),
      version: shortVersion(sv?.version), major, versionNum: num(sv?.versionNum), database: sv?.database ?? null, uptimeSec: num(sv?.uptimeSec), role: inRecovery === null ? null : inRecovery ? 'standby' : 'primary',
      connections, blocking, databases, totals: { sizeBytes: sizeSum, cacheHitPct: hitSum + readSum > 0 ? pct(hitSum, hitSum + readSum) : null, txPerSec },
      replication, maintenance, alerts, unavailable,
    },
    next: { at: now, dbs: counters },
  };
}

// ── Alertes sur transitions ─────────────────────────────────────────────────────────────────────────
const RECOVERY = { 'connections-high': 'connections-recovered', 'locks-blocking': 'locks-cleared', 'cache-low-hit-ratio': 'cache-recovered' };

/** Bloc standard incident-center : jamais de texte SQL ni de secret (identifiants et compteurs seulement). */
function standard(a) {
  if (a.kind === 'connections-high') return { entity: { type: 'database', id: a.id, name: 'Connections' }, metrics: [{ label: 'usage', value: a.usedPct, unit: '%', threshold: a.thresholdPct }, { label: 'connections', value: a.total, unit: '', threshold: a.max }] };
  if (a.kind === 'locks-blocking') return { entity: { type: 'database', id: a.id, name: `Blocking pid ${a.id}` }, metrics: [{ label: 'blocked', value: a.blocked, unit: '', threshold: null }], rawOutput: `blockingPid: ${a.blockingPid}\nuser: ${a.user}\ndb: ${a.db}\nmaxWaitMs: ${a.maxWaitMs}`, suggestedActions: [{ label: 'Inspect blocking session', actionType: 'open', payload: { pid: a.blockingPid } }] };
  if (a.kind === 'cache-low-hit-ratio') return { entity: { type: 'database', id: a.id, name: a.db }, metrics: [{ label: 'cacheHit', value: a.hitPct, unit: '%', threshold: a.thresholdPct, direction: 'below' }] };
  return {};
}

function emitTransitions(ctx, inst, st, snapshot) {
  const now = new Set(snapshot.alerts.map((a) => `${a.kind}|${a.id}`));
  for (const a of snapshot.alerts) {
    const key = `${a.kind}|${a.id}`;
    if (st.active.has(key)) continue;
    const { kind, severity, id, ...rest } = a;
    ctx.events.emit(`postgres-manager.${kind}`, { ...rest, ...standard(a) }, { instanceId: inst.id, severity });
  }
  for (const key of st.active) {
    if (now.has(key)) continue;
    const i = key.indexOf('|');
    const kind = key.slice(0, i); const id = key.slice(i + 1);
    const rec = RECOVERY[kind];
    if (rec) ctx.events.emit(`postgres-manager.${rec}`, { id, entity: { type: 'database', id, name: id } }, { instanceId: inst.id, severity: 'info' });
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
    // Chaque requête est isolée, mais si le bloc « serveur » échoue pour une cause de connexion la cible est injoignable :
    // chemin d'échec (degraded → down) plutôt qu'un snapshot vide.
    if (!raw.server.ok && LINK_CODES.has(raw.server.code)) throw new PgErr(raw.server.code);
    const slow = await fetchSlow(ctx, cfg, st, { raw, now, force: forceSlow });
    built = buildSnapshot(raw, { prev: st.prev, now, cfg, slow });
  } catch (e) {
    const code = e instanceof PgErr ? e.code : codeOf(e);
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    const snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code, alerts: st.snapshot?.alerts ?? [] };
    st.snapshot = snapshot;
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('postgres-manager.down', { error: code, entity: { type: 'database', name: instance.name }, rawOutput: `error: ${code}` }, { instanceId: instance.id, severity: 'critical' });
    st.prevStatus = status;
    await persistSnapshot(ctx, instance.id, snapshot, { ts: snapshot.ts, status });
    return { status };
  }

  const { snapshot, next } = built;
  st.failures = 0;
  st.prev = next ?? st.prev;
  st.snapshot = snapshot;
  if (st.prevStatus === 'down') ctx.events.emit('postgres-manager.recovered', {}, { instanceId: instance.id, severity: 'info' });
  st.prevStatus = snapshot.status;
  emitTransitions(ctx, instance, st, snapshot);
  const c = snapshot.connections;
  const sample = {
    ts: snapshot.ts, status: snapshot.status, connections: c?.total ?? null, active: c?.active ?? null, idleInTx: c?.idleInTx ?? null, waiting: c?.waiting ?? null,
    blocked: snapshot.blocking?.count ?? null, txPerSec: snapshot.totals.txPerSec, cacheHitPct: snapshot.totals.cacheHitPct, sizeBytes: snapshot.totals.sizeBytes,
  };
  pushSample(instance.id, sample);
  ctx.events.emit('postgres-manager.metrics', { status: snapshot.status, connections: sample.connections, usedPct: c?.usedPct ?? null, cacheHitPct: sample.cacheHitPct, blocked: sample.blocked, txPerSec: sample.txPerSec }, { instanceId: instance.id, severity: 'info' });
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  return { status: snapshot.status };
}
