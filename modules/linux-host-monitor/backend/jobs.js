import { collect } from './collect.js';
import { checkUpdates as audit } from './updates.js';
import { normConfig } from './validate.js';
import { stateOf } from './state.js';

// Ticks fixes (5 s) ; l'espacement réel suit la configuration de l'instance.
export async function collectMetrics(instance, ctx, { signal } = {}) {
  const r = await collect(instance, ctx, { signal });
  return r.status === 'unknown' ? undefined : { status: r.status };
}

/** Audit périodique des mises à jour (toutes les `updatesCheckIntervalHours`). Un échec n'altère pas l'état de l'instance. */
export async function checkUpdates(instance, ctx) {
  const st = stateOf(instance.id);
  let cfg;
  try { cfg = normConfig(instance.config); } catch { return undefined; }
  const now = Date.now();
  if (st.pkgBusy || st.updatesRunning || (st.updatesAt && now - st.updatesAt < cfg.updatesEveryMs)) return undefined;
  if (st.prevStatus === 'down' || st.failures > 0) return undefined; // hôte injoignable : on attend la collecte
  st.updatesAt = now; // espace les tentatives même en cas d'échec
  st.updatesRunning = audit(ctx, instance, cfg, { refresh: cfg.autoRefreshUpdates })
    .catch((e) => ctx.logger?.warn?.({ code: e.code ?? 'error' }, 'linux-host-monitor: audit des mises à jour en échec'))
    .finally(() => { st.updatesRunning = null; });
  await st.updatesRunning;
  return undefined;
}
