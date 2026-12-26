import { collect } from './collect.js';
import { runDueAutoPrune } from './autoprune.js';

// Tick fixe (5 s) ; l'espacement réel suit `pollingIntervalSec` de l'instance (voir collect).
export async function collectMetrics(instance, ctx, { signal } = {}) {
  const r = await collect(instance, ctx, { signal });
  if (r.status === 'unknown') return undefined; // tick sauté
  // Sans attendre : un nettoyage peut durer des minutes et ne doit pas bloquer la collecte.
  runDueAutoPrune(ctx, instance).catch((e) => ctx.logger?.warn?.({ err: e.code ?? 'error' }, 'docker-manager: épuration automatique ignorée'));
  return { status: r.status };
}
