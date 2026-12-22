// Collecte : santé (sys.dm_os_*), bases + fichiers, sauvegardes (msdb), blocages, jobs SQL Agent.
// Un échec de la cible est un *résultat* (statut + code), jamais une exception de job.
import { run, codeOf } from './client.js';
import * as Q from './queries.js';
import { SqlErr, SYSTEM_DBS, redactSql, safeMessage } from './validate.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const MAX_DB_USAGE = 50;
const SLOW_MS = 60_000; // sauvegardes, jobs
const USAGE_MS = 300_000; // occupation interne des fichiers (un pool par base)
const LINK_CODES = new Set(['CONNECT', 'AUTH', 'TIMEOUT', 'TLS', 'CLOSED', 'INVALID_TARGET']);
const BAD_STATES = new Set(['OFFLINE', 'SUSPECT', 'RECOVERY_PENDING', 'EMERGENCY']);
const JOB_STATUS = { 0: 'failed', 1: 'succeeded', 2: 'retry', 3: 'canceled', 4: 'running' };

const round1 = (n) => Math.round(n * 10) / 10;
const num = (v) => { if (v === null || v === undefined) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const pct = (a, b) => (a !== null && b !== null && b > 0 ? round1((a / b) * 100) : null);
const wrap = (p) => p.then((r) => ({ ok: true, v: r.rows }), (e) => ({ ok: false, code: codeOf(e) }));
const iso = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null);
const hhmmss = (d) => { const n = num(d); return n === null ? null : Math.floor(n / 10000) * 3600 + (Math.floor(n / 100) % 100) * 60 + (n % 100); };

// ── Arbre des blocages ──────────────────────────────────────────────────────────────────────────────
/** rows : [{ spid, blockedBy, waitMs, … }] → { count, maxWaitMs, heads:[nœud avec children] }. Tolère les cycles (deadlock). */
export function buildBlockingTree(rows) {
  const by = new Map(rows.map((r) => [r.spid, { ...r, children: [] }]));
  const parentId = (n) => (n.blockedBy > 0 && n.blockedBy !== n.spid && by.has(n.blockedBy) ? n.blockedBy : null);
  const roots = [];
  for (const n of by.values()) { const p = parentId(n); if (p === null) roots.push(n); else by.get(p).children.push(n); }
  const seen = new Set();
  const walk = (n) => { if (seen.has(n.spid)) return; seen.add(n.spid); n.children.forEach(walk); };
  roots.forEach(walk);
  for (const start of [...by.values()].sort((a, b) => a.spid - b.spid)) {
    if (seen.has(start.spid)) continue;
    // `start` est dans un cycle ou suspendu à un cycle : on remonte jusqu'à un nœud déjà rencontré (membre du cycle) et on le détache.
    const trail = new Set();
    let cur = start;
    while (!trail.has(cur.spid)) { trail.add(cur.spid); cur = by.get(parentId(cur)); }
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
  const heads = roots.sort((a, b) => b.blockedCount - a.blockedCount);
  return { count: rows.filter((r) => r.blockedBy !== 0).length, maxWaitMs: heads.reduce((a, h) => Math.max(a, h.maxWaitMs), 0), heads };
}

const toNode = (n, redact = true) => ({
  spid: n.spid, blockedBy: n.blockedBy > 0 ? n.blockedBy : null, waitType: n.waitType ?? null, waitMs: num(n.waitMs) ?? 0, resource: n.resource ?? null,
  db: n.db ?? null, login: n.login ?? null, host: n.host ?? null, app: n.app ?? null, status: n.status ?? null, openTran: num(n.openTran) ?? 0, command: n.command ?? null,
  sql: redact ? redactSql(n.sqlText, 500) : (n.sqlText ?? null), blockedCount: n.blockedCount, maxWaitMs: n.maxWaitMs, ...(n.cycle ? { cycle: true } : {}),
  children: n.children.map((c) => toNode(c, redact)),
});

/** Lecture brute des blocages (utilisée par la collecte, la route et l'outil MCP). `redact:false` conserve le T-SQL complet (UI opérateur). */
export function blockingFromRows(rows, { redact = true } = {}) {
  const t = buildBlockingTree(rows.map((r) => ({ ...r, spid: num(r.spid), blockedBy: num(r.blockedBy) ?? 0, waitMs: num(r.waitMs) ?? 0 })));
  return { count: t.count, maxWaitMs: t.maxWaitMs, heads: t.heads.map((h) => toNode(h, redact)) };
}

// ── Récupération brute ──────────────────────────────────────────────────────────────────────────────
export async function fetchFast(ctx, cfg) {
  return run(ctx, cfg, async ({ query }) => {
    const [server, counters, cpu, sessions, blocking, databases, files] = await Promise.all([
      wrap(query(Q.SERVER)), wrap(query(Q.COUNTERS)), wrap(query(Q.CPU)), wrap(query(Q.SESSIONS)), wrap(query(Q.BLOCKING)), wrap(query(Q.DATABASES)), wrap(query(Q.MASTER_FILES)),
    ]);
    return { server, counters, cpu, sessions, blocking, databases, files };
  }, { timeoutMs: 8000 });
}

async function fetchUsage(ctx, cfg, names) {
  const out = {};
  let i = 0;
  const worker = async () => {
    while (i < names.length) {
      const name = names[i++];
      try { out[name] = { ok: true, v: (await run(ctx, cfg, ({ query }) => query(Q.FILE_USAGE), { database: name, timeoutMs: 8000 })).rows }; } catch (e) { out[name] = { ok: false, code: codeOf(e) }; }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return out;
}

/** Jeux « lents » (cache) : sauvegardes + jobs 60 s, occupation des fichiers 5 min. */
export async function fetchSlow(ctx, cfg, st, { raw, now, force = false } = {}) {
  const slow = st.slow;
  const due = (k, ms) => force || !slow[k] || now - slow[k].at >= ms;
  const edition = num(raw?.server?.ok ? raw.server.v[0]?.engineEdition : null);
  if (due('backups', SLOW_MS)) {
    const r = await run(ctx, cfg, async ({ query }) => wrap(query(Q.BACKUPS)), { timeoutMs: 10_000 }).catch((e) => ({ ok: false, code: codeOf(e) }));
    slow.backups = { at: now, ...r };
  }
  if (due('agent', SLOW_MS)) {
    if (edition === 4) slow.agent = { at: now, available: false, reason: 'express', state: null, jobs: [] };
    else {
      const r = await run(ctx, cfg, async ({ query }) => ({ jobs: await wrap(query(Q.JOBS)), state: await wrap(query(Q.AGENT_STATE)) }), { timeoutMs: 10_000 }).catch((e) => ({ jobs: { ok: false, code: codeOf(e) }, state: { ok: false } }));
      slow.agent = { at: now, available: r.jobs.ok, reason: r.jobs.ok ? null : r.jobs.code, state: r.state.ok ? (r.state.v[0]?.state ?? null) : null, jobs: r.jobs.ok ? r.jobs.v : [] };
    }
  }
  if (due('usage', USAGE_MS)) {
    const online = raw?.databases?.ok ? raw.databases.v.filter((d) => d.state === 'ONLINE').map((d) => d.name).slice(0, MAX_DB_USAGE) : [];
    slow.usage = { at: now, data: await fetchUsage(ctx, cfg, online) };
  }
  return slow;
}

// ── Construction du snapshot (pure, exportée pour les tests) ────────────────────────────────────────
export function buildSnapshot(raw, { prev = null, now = Date.now(), cfg = {}, slow = {} } = {}) {
  const sv = raw.server.ok ? raw.server.v[0] ?? null : null;
  const cnt = raw.counters.ok ? Object.fromEntries(raw.counters.v.map((r) => [r.counter, num(r.value)])) : null;
  const cpuRow = raw.cpu.ok ? raw.cpu.v[0] : null;
  const sess = raw.sessions.ok ? raw.sessions.v[0] : null;
  const pleWarn = Number(cfg.pleWarnSec) || 300;
  const blockWarnMs = (Number(cfg.blockWarnSec) || 10) * 1000;
  const backupHours = Number(cfg.backupAlertThresholdHours) || 24;
  const uptimeSec = num(sv?.uptimeSec);
  const dt = prev ? (now - prev.at) / 1000 : 0;
  const alerts = [];

  const sqlPct = cpuRow ? num(cpuRow.sqlPct) : null;
  const idle = cpuRow ? num(cpuRow.idlePct) : null;
  const cpu = sqlPct !== null && idle !== null ? { sqlPct, otherPct: Math.max(0, 100 - idle - sqlPct) } : null;

  const bufferPoolMb = cnt?.['Database pages'] != null ? round1((cnt['Database pages'] * 8) / 1024) : null;
  const targetMb = num(sv?.targetMb); const committedMb = num(sv?.committedMb);
  const memory = sv ? { targetMb, committedMb, bufferPoolMb, pct: pct(committedMb, targetMb) } : null;

  const ple = cnt?.['Page life expectancy'] ?? null;
  const batchTotal = cnt?.['Batch Requests/sec'] ?? null;
  let batchPerSec = null;
  if (batchTotal !== null && prev?.batch != null && dt > 0 && batchTotal >= prev.batch) batchPerSec = round1((batchTotal - prev.batch) / dt);
  if (ple !== null && ple < pleWarn && (uptimeSec === null || uptimeSec > 300)) alerts.push({ kind: 'ple-low', id: 'ple', severity: 'warning', ple, thresholdSec: pleWarn });

  // Blocages
  let blocking = null;
  if (raw.blocking.ok) {
    blocking = blockingFromRows(raw.blocking.v);
    for (const h of blocking.heads) {
      if (h.maxWaitMs >= blockWarnMs) alerts.push({ kind: 'blocking', id: String(h.spid), severity: 'warning', headSpid: h.spid, blocked: h.blockedCount, maxWaitMs: h.maxWaitMs, login: h.login, host: h.host, db: h.db, sql: h.sql });
    }
  }

  // Bases + fichiers + sauvegardes
  const filesBy = new Map();
  for (const f of raw.files.ok ? raw.files.v : []) { const k = num(f.dbId); (filesBy.get(k) ?? filesBy.set(k, []).get(k)).push(f); }
  const bk = slow.backups?.ok ? new Map() : null;
  for (const b of bk ? slow.backups.v : []) { (bk.get(b.db) ?? bk.set(b.db, {}).get(b.db))[b.type] = { at: iso(b.finishedAt), ageHours: round1((num(b.ageMin) ?? 0) / 60), sizeMb: num(b.sizeMb) }; }
  const usage = slow.usage?.data ?? {};
  const databases = [];
  for (const d of raw.databases.ok ? raw.databases.v : []) {
    const id = num(d.id);
    const list = filesBy.get(id) ?? [];
    const sum = (rows, key) => rows.reduce((a, r) => a + (num(r[key]) ?? 0), 0);
    const u = usage[d.name]?.ok ? usage[d.name].v : null;
    const data = (u ?? list).filter((f) => f.type === 'ROWS'); const log = (u ?? list).filter((f) => f.type === 'LOG');
    const dataMb = round1(sum(data, 'sizeMb')); const logMb = round1(sum(log, 'sizeMb'));
    const dataUsedMb = u ? round1(sum(data, 'usedMb')) : null; const logUsedMb = u ? round1(sum(log, 'usedMb')) : null;
    const b = bk?.get(d.name) ?? {};
    const isUser = id > 4 && !SYSTEM_DBS.has(String(d.name).toLowerCase());
    const backup = bk ? { full: b.D ?? null, diff: b.I ?? null, log: b.L ?? null } : null;
    const needsBackup = bk && isUser && d.state === 'ONLINE' && (num(d.ageHours) ?? 0) >= backupHours;
    const fullOverdue = !!needsBackup && (!b.D || b.D.ageHours > backupHours);
    const row = {
      id, name: d.name, state: d.state, recovery: d.recovery, compat: num(d.compat), readOnly: !!d.readOnly, system: !isUser,
      dataMb, logMb, dataUsedMb, logUsedMb, dataUsedPct: pct(dataUsedMb, dataMb), logUsedPct: pct(logUsedMb, logMb),
      files: (u ?? list).slice(0, 20).map((f) => ({ name: f.name, type: f.type, sizeMb: round1(num(f.sizeMb) ?? 0), usedMb: f.usedMb !== undefined ? round1(num(f.usedMb) ?? 0) : null })),
      backup, fullOverdue, fullLagHours: fullOverdue ? (b.D ? round1(b.D.ageHours - backupHours) : null) : null,
    };
    databases.push(row);
    if (BAD_STATES.has(d.state)) alerts.push({ kind: 'database-offline', id: d.name, severity: 'critical', db: d.name, state: d.state });
    if (fullOverdue) alerts.push({ kind: 'backup-overdue', id: d.name, severity: 'warning', db: d.name, ageHours: b.D?.ageHours ?? null, thresholdHours: backupHours });
  }

  // Jobs SQL Agent
  let agent = null;
  if (slow.agent) {
    const a = slow.agent;
    const jobs = a.jobs.map((j) => {
      const running = num(j.running) === 1;
      const last = num(j.lastStatus);
      return { jobId: String(j.jobId).toLowerCase(), name: j.name, enabled: !!j.enabled, status: running ? 'running' : (last === null ? 'unknown' : (JOB_STATUS[last] ?? 'unknown')), lastRun: iso(j.lastRun), durationSec: hhmmss(j.lastDuration), message: last === 0 ? safeMessage(j.lastMessage, 300) : null };
    });
    agent = { available: a.available, reason: a.reason ?? null, state: a.state ?? null, jobs, failed: jobs.filter((j) => j.enabled && j.status === 'failed').length };
    for (const j of jobs) if (j.enabled && j.status === 'failed') alerts.push({ kind: 'job-failed', id: j.name, severity: 'warning', job: j.name, lastRun: j.lastRun });
  }

  const unavailable = ['server', 'counters', 'cpu', 'sessions', 'blocking', 'databases'].filter((k) => !raw[k].ok).map((k) => ({ section: k, code: raw[k].code }));
  if (slow.backups && !slow.backups.ok) unavailable.push({ section: 'backups', code: slow.backups.code });
  const status = !sv ? 'degraded' : alerts.length ? 'degraded' : 'ok';
  const first = String(sv?.version ?? '').split('\n')[0].trim();
  return {
    snapshot: {
      ts: new Date(now).toISOString(), status, ...(!sv ? { error: raw.server.code ?? 'error' } : {}),
      version: first || null, edition: sv?.edition ?? null, productVersion: sv?.productVersion ?? null, productLevel: sv?.productLevel ?? null, engineEdition: num(sv?.engineEdition), uptimeSec, cpuCount: num(sv?.cpuCount),
      cpu, memory, ple, batchPerSec, connections: cnt?.['User Connections'] ?? null,
      sessions: sess ? { total: num(sess.total) ?? 0, active: num(sess.active) ?? 0 } : null,
      blocking, databases, agent, backupThresholdHours: backupHours, alerts, unavailable,
    },
    next: batchTotal !== null ? { at: now, batch: batchTotal } : null,
  };
}

// ── Alertes sur transitions ─────────────────────────────────────────────────────────────────────────
const RECOVERY = { 'database-offline': 'database-recovered', blocking: 'blocking-cleared', 'ple-low': 'ple-recovered', 'backup-overdue': 'backup-recovered', 'job-failed': 'job-recovered' };

function emitTransitions(ctx, inst, st, snapshot) {
  const now = new Set(snapshot.alerts.map((a) => `${a.kind}|${a.id}`));
  for (const a of snapshot.alerts) {
    const key = `${a.kind}|${a.id}`;
    if (st.active.has(key)) continue;
    const { kind, severity, id, ...rest } = a;
    ctx.events.emit(`sqlserver-manager.${kind}`, rest, { instanceId: inst.id, severity });
  }
  for (const key of st.active) {
    if (now.has(key)) continue;
    const i = key.indexOf('|');
    const kind = key.slice(0, i); const id = key.slice(i + 1);
    const rec = RECOVERY[kind];
    if (rec) ctx.events.emit(`sqlserver-manager.${rec}`, { id }, { instanceId: inst.id, severity: 'info' });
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
    // Chaque requête est isolée (un bloc en échec ne casse pas les autres), mais si le bloc « serveur » échoue pour une cause de
    // connexion, la cible est injoignable : on passe par le chemin d'échec (degraded → down) plutôt que par un snapshot vide.
    if (!raw.server.ok && LINK_CODES.has(raw.server.code)) throw new SqlErr(raw.server.code);
    const slow = await fetchSlow(ctx, cfg, st, { raw, now, force: forceSlow });
    built = buildSnapshot(raw, { prev: st.prev, now, cfg, slow });
  } catch (e) {
    const code = e instanceof SqlErr ? e.code : codeOf(e);
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    const snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code, alerts: st.snapshot?.alerts ?? [] };
    st.snapshot = snapshot;
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('sqlserver-manager.down', { error: code }, { instanceId: instance.id, severity: 'critical' });
    st.prevStatus = status;
    await persistSnapshot(ctx, instance.id, snapshot, { ts: snapshot.ts, status });
    return { status };
  }

  const { snapshot, next } = built;
  st.failures = 0;
  st.prev = next ?? st.prev;
  st.snapshot = snapshot;
  if (st.prevStatus === 'down') ctx.events.emit('sqlserver-manager.recovered', {}, { instanceId: instance.id, severity: 'info' });
  st.prevStatus = snapshot.status;
  emitTransitions(ctx, instance, st, snapshot);
  const sample = {
    ts: snapshot.ts, status: snapshot.status, cpuSql: snapshot.cpu?.sqlPct ?? null, cpuOther: snapshot.cpu?.otherPct ?? null, ple: snapshot.ple, batchPerSec: snapshot.batchPerSec,
    connections: snapshot.connections, sessions: snapshot.sessions?.active ?? null, blocked: snapshot.blocking?.count ?? null, bufferPoolMb: snapshot.memory?.bufferPoolMb ?? null, memPct: snapshot.memory?.pct ?? null,
  };
  pushSample(instance.id, sample);
  ctx.events.emit('sqlserver-manager.metrics', { status: snapshot.status, cpuSql: sample.cpuSql, ple: sample.ple, batchPerSec: sample.batchPerSec, blocked: sample.blocked, sessions: sample.sessions }, { instanceId: instance.id, severity: 'info' });
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  return { status: snapshot.status };
}
