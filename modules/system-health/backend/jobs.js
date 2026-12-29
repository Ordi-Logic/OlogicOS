import { collectMetrics, lastMetrics } from './collect.js';

export async function collect(instance, ctx) {
  const { metrics, status, prev } = await collectMetrics(instance);
  lastMetrics.set(instance.id, metrics);
  const opts = { instanceId: instance.id };
  ctx.events.emit('system-health.metrics', metrics, { ...opts, severity: 'info' });
  if (status === 'degraded' && prev !== 'degraded') ctx.events.emit('system-health.threshold', { breaches: metrics.breaches, cpu: metrics.cpu.pct, memory: metrics.memory.pct, disk: metrics.disk.pct ?? null }, { ...opts, severity: 'warning', persist: true });
  if (status === 'ok' && prev === 'degraded') ctx.events.emit('system-health.recovered', {}, { ...opts, severity: 'info', persist: true });
  // Premier relevé après un démarrage : referme un incident resté ouvert si les seuils sont revenus à la normale entre-temps.
  if (status === 'ok' && prev === 'unknown') ctx.events.emit('system-health.recovered', {}, { ...opts, severity: 'info' });
  return { status };
}
