import { runtime } from './state.js';

/** Supervision : état, capacité, nœuds ; événements sur changement d'état (une fois par transition). */
export async function collect(instance, ctx) {
  const id = String(instance.id ?? instance._id);
  let cfg;
  try { cfg = runtime.cfgOf(instance); } catch { return { status: 'down' }; }
  const snap = await runtime.snapshot(cfg);
  const flag = (k, on) => { const f = runtime.flags.get(id) ?? new Set(); const was = f.has(k); if (on) f.add(k); else f.delete(k); runtime.flags.set(id, f); return on && !was ? 'set' : !on && was ? 'cleared' : null; };
  const emit = (type, payload, severity) => ctx.events.emit(`seaweedfs.${type}`, { instanceId: id, ...payload }, { instanceId: id, severity });

  const down = flag('down', snap.state === 'down');
  if (down === 'set') emit('cluster_down', {}, 'critical'); else if (down === 'cleared') emit('cluster_recovered', {}, 'info');
  if (snap.state !== 'down') {
    const cap = flag('cap', snap.usedPct >= cfg.warnPct);
    if (cap === 'set') emit('capacity_high', { usedPct: snap.usedPct }, snap.usedPct >= cfg.critPct ? 'critical' : 'warning'); else if (cap === 'cleared') emit('capacity_recovered', { usedPct: snap.usedPct }, 'info');
    const s3 = flag('s3', !!snap.s3 && !snap.s3.up);
    if (s3 === 'set') emit('s3_down', {}, 'warning'); else if (s3 === 'cleared') emit('s3_recovered', {}, 'info');
    if (flag('ro', (snap.volumes?.readOnly ?? 0) > 0) === 'set') emit('volume_readonly', { count: snap.volumes.readOnly }, 'warning');
    const n = snap.topology.nodes.length; const expected = Math.max(runtime.nodes.get(id) ?? 0, n);
    runtime.nodes.set(id, expected); // référence = maximum observé
    const lost = flag('lost', n < expected);
    if (lost === 'set') emit('node_lost', { expected, now: n }, 'warning'); else if (lost === 'cleared') emit('node_recovered', { now: n }, 'info');
    try { await ctx.db?.forInstance?.(id)?.collection?.('samples')?.insertOne?.({ ts: new Date(), usedPct: snap.usedPct, nodes: n, volumes: snap.volumes?.distinct ?? 0, bytes: snap.volumes?.bytes ?? 0 }); } catch { /* best-effort */ }
  }
  return { status: snap.state };
}
