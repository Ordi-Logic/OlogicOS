// Collecte périodique : chaque bloc de requêtes est isolé (un bloc en échec ne casse pas les autres) ; si le bloc « instance »
// échoue pour une cause de connexion, la cible est injoignable → degraded puis down après 3 échecs.
import { run, rowsOf, codeOf } from './client.js';
import { OraErr } from './validate.js';
import { Q } from './queries.js';
import { buildBlocking } from './ops.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 3;
const LINK_CODES = new Set(['CONNECT', 'TIMEOUT', 'AUTH', 'TLS', 'DRIVER']);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
const clamp = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(Math.max(x, lo), hi) : d; };

async function block(ctx, cfg, sql, binds) {
  try { return { ok: true, v: rowsOf(await run(ctx, cfg, ({ query }) => query(sql, binds ?? [], { maxRows: 500 }))) }; } catch (e) { return { ok: false, code: codeOf(e) }; }
}

export async function fetchAll(ctx, cfg) {
  const [instance, database, sessions, limit, metrics, tablespaces, blocking] = await Promise.all([
    block(ctx, cfg, Q.instance), block(ctx, cfg, Q.database), block(ctx, cfg, Q.sessions), block(ctx, cfg, Q.limit),
    block(ctx, cfg, Q.metrics), block(ctx, cfg, Q.tablespaces), block(ctx, cfg, Q.blocking),
  ]);
  return { instance, database, sessions, limit, metrics, tablespaces, blocking };
}

export function buildSnapshot(raw, { cfg = {}, now = Date.now() } = {}) {
  const tsWarn = clamp(cfg.tablespaceWarnPct, 1, 100, 90);
  const sessWarn = clamp(cfg.sessionWarnPct, 1, 100, 85);
  const blockWarn = clamp(cfg.blockWarnSec, 1, 3600, 10);
  const alerts = [];
  const inst = raw.instance.ok ? raw.instance.v[0] : null;
  const db = raw.database.ok ? raw.database.v[0] : null;
  const started = inst?.STARTED ? new Date(inst.STARTED) : null;
  const uptimeSec = started && !Number.isNaN(started.getTime()) ? Math.max(0, Math.round((now - started.getTime()) / 1000)) : null;

  const sess = raw.sessions.ok ? raw.sessions.v[0] : null;
  const lim = raw.limit.ok ? raw.limit.v[0] : null;
  const limitN = num(lim?.LIM);
  const total = num(sess?.TOTAL) ?? 0;
  const sessPct = limitN ? round1((100 * (num(lim?.CUR) ?? total)) / limitN) : null;
  if (sessPct !== null && sessPct >= sessWarn) alerts.push({ kind: 'sessions-high', id: 'sessions', severity: 'warning', pct: sessPct, thresholdPct: sessWarn });

  const m = Object.fromEntries((raw.metrics.ok ? raw.metrics.v : []).map((r) => [r.NAME, num(r.VALUE)]));
  const metrics = raw.metrics.ok ? {
    cpuPct: round1(m['Host CPU Utilization (%)'] ?? null), dbCpuRatio: round1(m['Database CPU Time Ratio'] ?? null), activeSessionsAvg: round1(m['Average Active Sessions'] ?? null),
    tps: round1(m['User Transaction Per Sec'] ?? null), execPerSec: round1(m['Executions Per Sec'] ?? null), physReadsPerSec: round1(m['Physical Reads Per Sec'] ?? null),
    logicalReadsPerSec: round1(m['Logical Reads Per Sec'] ?? null), bufferHitPct: round1(m['Buffer Cache Hit Ratio'] ?? null), openCursors: m['Current Open Cursors Count'] ?? null,
  } : null;

  const tablespaces = (raw.tablespaces.ok ? raw.tablespaces.v : []).map((t) => ({ name: t.NAME, kind: t.KIND, usedMb: num(t.USED_MB), sizeMb: num(t.SIZE_MB), usedPct: num(t.USED_PCT) }));
  for (const t of tablespaces) if (t.usedPct !== null && t.usedPct >= tsWarn) alerts.push({ kind: 'tablespace-full', id: t.name, severity: t.usedPct >= 97 ? 'critical' : 'warning', tablespace: t.name, usedPct: t.usedPct, thresholdPct: tsWarn });

  const blocking = raw.blocking.ok ? buildBlocking(raw.blocking.v, { redact: true }) : null;
  if (blocking && blocking.count > 0 && blocking.maxWaitSec >= blockWarn) alerts.push({ kind: 'blocking', id: 'blocking', severity: 'warning', blocked: blocking.count, maxWaitSec: blocking.maxWaitSec });

  const unavailable = ['instance', 'database', 'sessions', 'limit', 'metrics', 'tablespaces', 'blocking'].filter((k) => !raw[k].ok).map((k) => ({ section: k, code: raw[k].code }));
  const status = !inst || alerts.length ? 'degraded' : 'ok';
  return {
    ts: new Date(now).toISOString(), status, ...(!inst ? { error: raw.instance.code ?? 'error' } : {}),
    version: inst?.VERSION ?? null, instanceName: inst?.INSTANCE_NAME ?? null, hostName: inst?.HOST_NAME ?? null, role: db?.ROLE ?? inst?.ROLE ?? null, dbName: db?.NAME ?? null,
    openMode: db?.OPEN_MODE ?? null, logMode: db?.LOG_MODE ?? null, clustered: inst?.CLUSTERED === 'YES', uptimeSec,
    sessions: sess ? { total, active: num(sess.ACTIVE_COUNT) ?? 0, limit: limitN, pct: sessPct } : null,
    metrics, tablespaces, blocking, alerts, unavailable,
  };
}

// ── Alertes sur transitions ─────────────────────────────────────────────────────────────────────────
const RECOVERY = { 'tablespace-full': 'tablespace-recovered', blocking: 'blocking-cleared', 'sessions-high': 'sessions-recovered' };

function emitTransitions(ctx, inst, st, snapshot) {
  const now = new Set(snapshot.alerts.map((a) => `${a.kind}|${a.id}`));
  for (const a of snapshot.alerts) {
    const key = `${a.kind}|${a.id}`;
    if (st.active.has(key)) continue;
    const { kind, severity, id, ...rest } = a;
    ctx.events.emit(`oracle-manager.${kind}`, rest, { instanceId: inst.id, severity });
  }
  for (const key of st.active) {
    if (now.has(key)) continue;
    const i = key.indexOf('|');
    const kind = key.slice(0, i); const id = key.slice(i + 1);
    const rec = RECOVERY[kind];
    if (rec) ctx.events.emit(`oracle-manager.${rec}`, { id }, { instanceId: inst.id, severity: 'info' });
  }
  st.active = now;
}

/** `pollingIntervalSec` : tick scheduler fixe (5 s) ; on saute les ticks trop rapprochés. */
export async function collect(instance, ctx, { force = false } = {}) {
  const cfg = instance.config ?? {};
  const st = stateOf(instance.id);
  const every = clamp(cfg.pollingIntervalSec, 10, 3600, 30) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  st.lastAt = now;

  let snapshot;
  try {
    const raw = await fetchAll(ctx, cfg);
    if (!raw.instance.ok && LINK_CODES.has(raw.instance.code)) throw new OraErr(raw.instance.code);
    snapshot = buildSnapshot(raw, { cfg, now });
  } catch (e) {
    const code = e instanceof OraErr ? e.code : codeOf(e);
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    const failed = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code, alerts: st.snapshot?.alerts ?? [] };
    st.snapshot = failed;
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('oracle-manager.down', { error: code }, { instanceId: instance.id, severity: 'critical' });
    st.prevStatus = status;
    await persistSnapshot(ctx, instance.id, failed, { ts: failed.ts, status });
    return { status };
  }

  st.failures = 0;
  st.snapshot = snapshot;
  if (st.prevStatus === 'down') ctx.events.emit('oracle-manager.recovered', {}, { instanceId: instance.id, severity: 'info' });
  st.prevStatus = snapshot.status;
  emitTransitions(ctx, instance, st, snapshot);
  const sample = {
    ts: snapshot.ts, status: snapshot.status, cpuPct: snapshot.metrics?.cpuPct ?? null, aas: snapshot.metrics?.activeSessionsAvg ?? null, tps: snapshot.metrics?.tps ?? null,
    execPerSec: snapshot.metrics?.execPerSec ?? null, sessions: snapshot.sessions?.total ?? null, active: snapshot.sessions?.active ?? null, blocked: snapshot.blocking?.count ?? null,
    maxTablespacePct: snapshot.tablespaces.reduce((a, t) => Math.max(a, t.usedPct ?? 0), 0) || null,
  };
  pushSample(instance.id, sample);
  ctx.events.emit('oracle-manager.metrics', { status: snapshot.status, cpuPct: sample.cpuPct, tps: sample.tps, sessions: sample.sessions, blocked: sample.blocked }, { instanceId: instance.id, severity: 'info' });
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  return { status: snapshot.status };
}
