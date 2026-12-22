import { collect } from './collect.js';

// Tick fixe (10 s) ; l'espacement réel suit pollingIntervalSec de l'instance (voir collect.js).
export async function collectMetrics(instance, ctx, { signal } = {}) {
  const r = await collect(instance, ctx, { signal });
  // Tick sauté : on ne touche pas à l'état de l'instance.
  return r.status === 'unknown' ? undefined : { status: r.status };
}
