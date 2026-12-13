// Collecte : serverStatus, hello, replSetGetStatus, listDatabases + dbStats, currentOp.
// Un échec de la cible est un *résultat* (statut + code), jamais une exception de job.
import { run, codeOf, MongoErr } from './client.js';
import { currentOps } from './admin.js';
import { stateOf, pushSample, persistSnapshot, rememberOps } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const MAX_DBS = 100;
const round1 = (n) => Math.round(n * 10) / 10;
const pct = (a, b) => (b > 0 ? round1((a / b) * 100) : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v?.valueOf === 'function' && Number.isFinite(Number(v.valueOf())) ? Number(v.valueOf()) : null));
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: codeOf(e) }));

export async function fetchRaw(ctx, cfg, { slowOpSec = 2 } = {}) {
  return run(ctx, cfg, async (db) => {
    const admin = db.client.db('admin');
    const [ss, hello, repl, dbs, ops] = await Promise.all([
      wrap(admin.command({ serverStatus: 1, repl: 0, metrics: 0, locks: 0, maxTimeMS: 5000 })),
      wrap(admin.command({ hello: 1 })),
      wrap(admin.command({ replSetGetStatus: 1, maxTimeMS: 5000 })),
      wrap(admin.admin().listDatabases()),
      wrap(currentOps(db, { minSecs: 0 })),
    ]);
    const names = dbs.ok ? dbs.v.databases.map((d) => d.name).slice(0, MAX_DBS) : [];
    const stats = {};
    for (let i = 0; i < names.length; i += 5) {
      await Promise.all(names.slice(i, i + 5).map(async (n) => { stats[n] = await wrap(db.client.db(n).command({ dbStats: 1, maxTimeMS: 5000 })); }));
    }
    return { ss, hello, repl, dbs, stats, ops, slowOpSec };
  }, { timeoutMs: 8000 });
}

const roleOf = (h) => (!h?.ok ? null : h.v.msg === 'isdbgrid' ? 'MONGOS' : h.v.isWritablePrimary || h.v.ismaster ? (h.v.setName ? 'PRIMARY' : 'STANDALONE') : h.v.secondary ? 'SECONDARY' : h.v.arbiterOnly ? 'ARBITER' : 'OTHER');

function rate(cur, prev, dt) {
  if (cur === null || prev === null || prev === undefined || !(dt > 0)) return null;
  const d = cur - prev;
  return d < 0 ? null : round1(d / dt);
}

/** Construit le snapshot normalisé (pure, exportée pour les tests). */
export function buildSnapshot(raw, { prev = null, now = Date.now(), cfg = {} } = {}) {
  const ss = raw.ss.ok ? raw.ss.v : null;
  const lagWarn = Number(cfg.replLagWarnSec) || 10;
  const connLimit = Number(cfg.connUsagePct) || 85;
  const slowSecs = Number(cfg.slowOpSec) || raw.slowOpSec || 2;
  const dt = prev ? (now - prev.at) / 1000 : 0;

  const oc = ss?.opcounters ?? null;
  const ops = { insert: null, query: null, update: null, delete: null, command: null, getmore: null };
  for (const k of Object.keys(ops)) ops[k] = oc && prev?.opcounters ? rate(num(oc[k]), num(prev.opcounters[k]), dt) : null;
  const net = { inBps: null, outBps: null };
  if (ss?.network && prev?.net) { net.inBps = rate(num(ss.network.bytesIn), prev.net.in, dt); net.outBps = rate(num(ss.network.bytesOut), prev.net.out, dt); }

  const conn = ss?.connections ? { current: ss.connections.current ?? null, available: ss.connections.available ?? null, pct: pct(ss.connections.current, (ss.connections.current ?? 0) + (ss.connections.available ?? 0)) } : null;
  const wt = ss?.wiredTiger?.cache;
  const used = wt ? num(wt['bytes currently in the cache']) : null;
  const max = wt ? num(wt['maximum bytes configured']) : null;
  const cache = wt ? { usedB: used, maxB: max, pct: used !== null && max ? pct(used, max) : null, dirtyB: num(wt['tracked dirty bytes in the cache']), dirtyPages: num(wt['tracked dirty pages in the cache']) } : null;

  let replicaSet = null;
  const alerts = [];
  if (raw.repl.ok) {
    const members = raw.repl.v.members ?? [];
    const primary = members.find((m) => m.stateStr === 'PRIMARY');
    const list = members.map((m) => {
      const up = m.health === 1;
      const lag = primary && m.stateStr === 'SECONDARY' && m.optimeDate && primary.optimeDate ? Math.max(0, round1((new Date(primary.optimeDate) - new Date(m.optimeDate)) / 1000)) : null;
      return { name: m.name, state: m.stateStr, up, self: !!m.self, lagSec: lag, uptimeSec: m.uptime ?? null, pingMs: m.pingMs ?? null };
    });
    replicaSet = { name: raw.repl.v.set ?? null, primary: primary?.name ?? null, members: list, maxLagSec: list.reduce((a, m) => (m.lagSec !== null && m.lagSec > (a ?? -1) ? m.lagSec : a), null) };
    for (const m of list) {
      if (!m.up) alerts.push({ kind: 'member-down', id: m.name, severity: 'critical', state: m.state });
      else if (m.lagSec !== null && m.lagSec > lagWarn) alerts.push({ kind: 'replication-lag', id: m.name, severity: 'warning', lagSec: m.lagSec, thresholdSec: lagWarn });
    }
    if (!primary) alerts.push({ kind: 'no-primary', id: replicaSet.name ?? 'rs', severity: 'critical' });
  }
  if (conn?.pct !== null && conn?.pct !== undefined && conn.pct > connLimit) alerts.push({ kind: 'connections-high', id: 'pool', severity: 'warning', pct: conn.pct, current: conn.current, available: conn.available });

  const databases = [];
  for (const d of raw.dbs.ok ? raw.dbs.v.databases : []) {
    const st = raw.stats[d.name];
    const s = st?.ok ? st.v : {};
    databases.push({ name: d.name, sizeOnDisk: d.sizeOnDisk ?? null, dataSize: s.dataSize ?? null, storageSize: s.storageSize ?? null, indexSize: s.indexSize ?? null, collections: s.collections ?? null, objects: s.objects ?? null, empty: !!d.empty });
  }
  const sum = (k) => databases.reduce((a, d) => a + (d[k] ?? 0), 0);
  const totals = { databases: databases.length, sizeOnDisk: sum('sizeOnDisk'), dataSize: sum('dataSize'), indexSize: sum('indexSize'), collections: sum('collections'), objects: sum('objects') };

  const slowOps = raw.ops.ok ? raw.ops.v.filter((o) => o.secs >= slowSecs || o.waiting).slice(0, 50) : [];
  const unavailable = ['ss', 'hello', 'dbs', 'ops'].filter((k) => !raw[k].ok).map((k) => ({ section: k, code: raw[k].code }));

  const status = !ss ? 'degraded' : alerts.some((a) => a.kind !== 'slow-op') ? 'degraded' : 'ok';
  return {
    snapshot: {
      ts: new Date(now).toISOString(), status, ...(!ss ? { error: raw.ss.code } : {}),
      version: ss?.version ?? null, process: ss?.process ?? null, uptimeSec: ss?.uptime ?? null, host: ss?.host ?? null,
      storageEngine: ss?.storageEngine?.name ?? null, role: roleOf(raw.hello),
      connections: conn, mem: ss?.mem ? { residentMb: ss.mem.resident ?? null, virtualMb: ss.mem.virtual ?? null } : null,
      cache, ops, net, replicaSet, databases, totals, slowOps, alerts, unavailable,
    },
    next: oc || ss?.network ? { at: now, opcounters: oc ? Object.fromEntries(Object.keys(ops).map((k) => [k, num(oc[k])])) : null, net: ss?.network ? { in: num(ss.network.bytesIn), out: num(ss.network.bytesOut) } : null } : null,
  };
}

const RECOVERY = { 'member-down': 'member-recovered', 'replication-lag': 'replication-recovered', 'connections-high': 'connections-recovered' };

function emitTransitions(ctx, inst, st, snapshot) {
  const id = inst.id;
  const now = new Set(snapshot.alerts.map((a) => `${a.kind}|${a.id}`));
  for (const a of snapshot.alerts) {
    const key = `${a.kind}|${a.id}`;
    if (st.active.has(key) || !ctx.events) continue;
    const type = `mongodb-manager.${a.kind === 'no-primary' ? 'member-down' : a.kind}`;
    const { kind, severity, id: aid, ...rest } = a;
    ctx.events.emit(type, { member: aid, ...rest }, { instanceId: id, severity });
  }
  for (const key of st.active) {
    if (now.has(key)) continue;
    const [kind, aid] = key.split('|');
    const rec = RECOVERY[kind] ?? (kind === 'no-primary' ? 'member-recovered' : null);
    if (rec) ctx.events.emit(`mongodb-manager.${rec}`, { member: aid }, { instanceId: id, severity: 'info' });
  }
  st.active = now;
  const fresh = snapshot.slowOps.filter((o) => !st.seenOps.has(o.opid)).slice(0, 5);
  for (const o of fresh) ctx.events.emit('mongodb-manager.slow-op', { opid: o.opid, ns: o.ns, op: o.op, secs: o.secs, waiting: o.waiting, planSummary: o.planSummary }, { instanceId: id, severity: 'warning' });
  rememberOps(id, snapshot.slowOps.map((o) => o.opid));
}

/** `pollingIntervalSec` : tick scheduler fixe (5 s) ; on saute les ticks trop rapprochés. */
export async function collect(instance, ctx, { force = false } = {}) {
  const cfg = instance.config ?? {};
  const st = stateOf(instance.id);
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 30, 10), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  st.lastAt = now;

  let built;
  try {
    built = buildSnapshot(await fetchRaw(ctx, cfg, { slowOpSec: cfg.slowOpSec }), { prev: st.prev, now, cfg });
  } catch (e) {
    const code = e instanceof MongoErr ? e.code : codeOf(e);
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    const snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code, alerts: st.snapshot?.alerts ?? [] };
    st.snapshot = snapshot;
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('mongodb-manager.down', { error: code }, { instanceId: instance.id, severity: 'critical' });
    st.prevStatus = status;
    await persistSnapshot(ctx, instance.id, snapshot, { ts: snapshot.ts, status });
    return { status };
  }

  const { snapshot, next } = built;
  st.failures = 0;
  st.prev = next ?? st.prev;
  st.snapshot = snapshot;
  if (st.prevStatus === 'down') ctx.events.emit('mongodb-manager.recovered', {}, { instanceId: instance.id, severity: 'info' });
  st.prevStatus = snapshot.status;
  emitTransitions(ctx, instance, st, snapshot);
  const sample = { ts: snapshot.ts, status: snapshot.status, ops: snapshot.ops, cachePct: snapshot.cache?.pct ?? null, connPct: snapshot.connections?.pct ?? null, connections: snapshot.connections?.current ?? null };
  pushSample(instance.id, sample);
  ctx.events.emit('mongodb-manager.metrics', { status: snapshot.status, role: snapshot.role, ops: snapshot.ops, cachePct: sample.cachePct, connPct: sample.connPct, replMaxLagSec: snapshot.replicaSet?.maxLagSec ?? null }, { instanceId: instance.id, severity: 'info' });
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  return { status: snapshot.status };
}
