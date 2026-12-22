import { collect } from './collector.js';
import * as U from './updates.js';
import { normConfig } from './validate.js';
import { stateOf } from './state.js';

// Tick fixe (5 s) ; l'espacement réel suit `pollingIntervalSec` de l'instance.
export async function collectMetrics(instance, ctx, { signal } = {}) {
  const r = await collect(instance, ctx, { signal });
  return r.status === 'unknown' ? undefined : { status: r.status };
}

/**
 * Recherche périodique des mises à jour (`updatesCheckIntervalHours`, 0 = désactivée). Une recherche peut durer plusieurs
 * minutes, au-delà du délai des jobs : elle est lancée sans être attendue. Un échec n'altère pas l'état de l'instance.
 */
export async function checkUpdates(instance, ctx) {
  let cfg;
  try { cfg = normConfig(instance.config); } catch { return undefined; }
  if (stateOf(instance.id).failures > 0 || U.runningOf(instance.id)) return undefined;
  if (!U.isDue(await U.loadUpdates(ctx, instance.id), cfg.updatesEveryMs)) return undefined;
  void U.scan(ctx, instance).catch((e) => ctx.logger?.warn?.({ code: e.code ?? 'error' }, 'windows: recherche des mises à jour en échec'));
  return undefined;
}
