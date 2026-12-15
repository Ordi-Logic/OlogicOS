import { collect } from './collect.js';

// Tick fixe (30 s) ; l'espacement réel suit pollingIntervalSec de l'instance (voir collect.js).
export async function collectMetrics(instance, ctx, { signal } = {}) {
  const r = await collect(instance, ctx, { signal });
  return r.status === 'unknown' || r.skipped ? undefined : { status: r.status };
}
