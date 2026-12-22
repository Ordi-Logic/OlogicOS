import { collect } from './collect.js';

// Tick fixe (5 s) ; l'espacement réel suit pollingIntervalSec de l'instance (voir collect.js).
export async function collectMetrics(instance, ctx, { signal } = {}) {
  const r = await collect(instance, ctx, { signal });
  // Tick sauté : on renvoie le dernier état connu, sinon le scheduler repasserait l'instance à « ok ».
  return r.status === 'unknown' ? undefined : { status: r.status };
}
