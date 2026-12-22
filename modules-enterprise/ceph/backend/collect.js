import { createClient } from './client.js';
import { stateOf } from './state.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const HEALTH_STATUS = { HEALTH_OK: 'ok', HEALTH_WARN: 'degraded', HEALTH_ERR: 'down' };

/** Réduit la réponse de /api/health/minimal à un instantané stable et sans donnée sensible. */
export function summarize(h, cfg = {}) {
  const osds = h?.osd_map?.osds ?? [];
  const up = osds.filter((o) => o.up).length;
  const inn = osds.filter((o) => o.in).length;
  const stats = h?.df?.stats ?? {};
  const total = num(stats.total_bytes);
  const used = num(stats.total_used_raw_bytes ?? stats.total_used_bytes);
  const usedPct = total > 0 ? Math.round((used / total) * 1000) / 10 : null;
  const pgStates = h?.pg_info?.statuses ?? {};
  const pgTotal = Object.values(pgStates).reduce((a, n) => a + num(n), 0);
  const pgClean = Object.entries(pgStates).filter(([k]) => k === 'active+clean').reduce((a, [, n]) => a + num(n), 0);
  const healthRaw = h?.health?.status ?? 'HEALTH_ERR';
  const checks = Object.entries(h?.health?.checks ?? {}).slice(0, 50).map(([code, c]) => ({ code, severity: c?.severity, message: c?.summary?.message }));
  const quorum = h?.mon_status?.quorum ?? [];
  const mons = h?.mon_status?.monmap?.mons ?? [];
  const perf = h?.client_perf ?? {};
  return {
    health: healthRaw,
    status: HEALTH_STATUS[healthRaw] ?? 'degraded',
    checks,
    osd: { total: osds.length, up, in: inn, down: osds.filter((o) => !o.up).map((o) => o.osd).slice(0, 100) },
    mon: { total: mons.length, quorum: quorum.length },
    pg: { total: pgTotal, clean: pgClean, states: pgStates },
    capacity: { totalBytes: total, usedBytes: used, usedPct, warnPct: num(cfg.capacityWarnPct) || 80 },
    perf: { readBytesSec: num(perf.read_bytes_sec), writeBytesSec: num(perf.write_bytes_sec), readOpsSec: num(perf.read_op_per_sec), writeOpsSec: num(perf.write_op_per_sec) },
    pools: num(h?.pools?.length ?? h?.pg_info?.pools),
  };
}

function emitTransitions(ctx, inst, snap, st) {
  const ev = (name, data, severity) => ctx.events.emit(`ceph.${name}`, data, { instanceId: inst.id, severity });
  if (st.prevHealth !== null && st.prevHealth !== snap.health) {
    ev('health_changed', { from: st.prevHealth, to: snap.health, checks: snap.checks.map((c) => c.code).slice(0, 10) }, snap.health === 'HEALTH_OK' ? 'info' : snap.health === 'HEALTH_WARN' ? 'warning' : 'critical');
  }
  const down = new Set(snap.osd.down);
  for (const id of down) if (!st.downOsds.has(id)) ev('osd_down', { osd: id }, 'warning');
  for (const id of st.downOsds) if (!down.has(id)) ev('osd_up', { osd: id }, 'info');
  st.downOsds = down;
  const high = snap.capacity.usedPct !== null && snap.capacity.usedPct >= snap.capacity.warnPct;
  if (high && !st.capacityHigh) ev('capacity_high', { usedPct: snap.capacity.usedPct }, 'warning');
  st.capacityHigh = high;
}

export async function collect(instance, ctx, { force = false } = {}) {
  const st = stateOf(instance.id);
  const every = Math.max(10, Number(instance.config?.pollingIntervalSec) || 30) * 1000;
  if (!force && Date.now() - st.lastAt < every - 500) return { status: 'unknown', skipped: true };
  st.lastAt = Date.now();
  let snap;
  try {
    const h = await createClient(instance, ctx).get('api/health/minimal');
    snap = { ...summarize(h, instance.config), at: Date.now() };
  } catch (e) {
    const code = e.code ?? 'CONNECT';
    if (st.prevStatus !== 'down') ctx.events.emit('ceph.down', { error: code }, { instanceId: instance.id, severity: 'critical' });
    st.prevStatus = 'down';
    st.snapshot = { status: 'down', error: code, at: Date.now() };
    return { status: 'down', error: code };
  }
  if (st.prevStatus === 'down') ctx.events.emit('ceph.recovered', {}, { instanceId: instance.id, severity: 'info' });
  emitTransitions(ctx, instance, snap, st);
  st.prevHealth = snap.health;
  st.prevStatus = snap.status;
  st.snapshot = snap;
  ctx.events.emit('ceph.metrics', { status: snap.status, usedPct: snap.capacity.usedPct, osdUp: snap.osd.up, osdTotal: snap.osd.total }, { instanceId: instance.id, severity: 'info' });
  return { status: snap.status };
}
