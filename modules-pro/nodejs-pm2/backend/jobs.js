import { overview } from './apps.js';
import { stateOf, track } from './status.js';
import { ensureHost } from './setup.js';

// Tick fixe ; l'espacement réel suit `pollingIntervalSec` de l'instance.
export async function collect(instance, ctx) {
  const state = stateOf(instance.id);
  const every = Math.max(15, Number(instance.config?.pollingIntervalSec) || 60) * 1000;
  if (Date.now() - state.lastAt < every - 1000) return undefined;
  state.lastAt = Date.now();
  // Machine pas encore préparée : installation lancée ici, sans relevé ni alerte « hôte injoignable » d'ici là.
  let setup = null;
  try { setup = await ensureHost(ctx, instance); } catch { /* configuration incomplète : le relevé ci-dessous le signalera */ }
  if (setup?.status === 'installing') return { status: 'degraded' };
  if (setup?.status === 'failed') return { status: 'down' };
  let snapshot = null;
  try { snapshot = await overview(ctx, instance); } catch { /* cible injoignable : état `down`, pas d'exception */ }
  const r = track(state, snapshot);
  state.snapshot = snapshot;
  for (const e of r.events) ctx.events.emit(`nodejs-pm2.${e.type}`, e.payload, { instanceId: instance.id, severity: e.severity, persist: true });
  return { status: r.status };
}
