// Collecte périodique d'une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
import { createClient } from './client.js';
import { overview } from './data.js';
import { stateOf, persistSnapshot } from './state.js';

const SLOW_MS = 3000;

export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const every = Math.min(Math.max(Number(instance.config?.pollingIntervalSec) || 300, 60), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running;
  st.running = (async () => {
    const emit = (type, payload, severity, persist = true) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist });
    let snap = null; let error = null;
    try { snap = await overview(createClient(instance.config, ctx, { signal })); } catch (e) { error = e.code ?? 'error'; }
    const status = error ? 'down' : snap.unavailable.length || snap.latencyMs > SLOW_MS ? 'degraded' : 'ok';
    st.lastAt = Date.now();
    st.failures = error ? st.failures + 1 : 0;
    const snapshot = { ...(snap ?? st.snapshot ?? {}), ts: new Date().toISOString(), status, ...(error ? { error } : { error: undefined }) };
    st.snapshot = snapshot;
    await persistSnapshot(ctx, instance.id, snapshot);
    emit('wordpress.metrics', { status, latencyMs: snap?.latencyMs ?? null, pendingComments: snap?.counts.pendingComments ?? null, ...(error ? { error } : {}) }, 'info', false);
    if (status === 'down' && st.prevStatus !== 'down') emit('wordpress.down', { error }, 'critical');
    if (status !== 'down' && st.prevStatus === 'down') emit('wordpress.recovered', {}, 'info');
    st.prevStatus = status;
    return { status };
  })().finally(() => { st.running = null; });
  return st.running;
}
