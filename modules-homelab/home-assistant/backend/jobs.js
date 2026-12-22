// Job `supervise` : AUCUN appel vers Home Assistant (zéro polling). Il ouvre / remplace / ferme la session WebSocket de
// l'instance selon sa configuration, puis traduit l'état de la session en statut d'instance.
import { ensureSession, forgetInstance, sessionIds } from './state.js';

const DOWN_AFTER_MS = 120_000; // hors ligne depuis plus de 2 min → « down »
const SWEEP_EVERY_MS = 60_000;
let lastSweep = 0;

/** Ferme les sessions dont l'instance n'existe plus (le scheduler n'appelle plus le job d'une instance supprimée). */
export async function sweep(ctx, currentId, force = false) {
  if (!force && Date.now() - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = Date.now();
  for (const id of sessionIds()) {
    if (id === currentId) continue;
    try { await ctx.getInstance(id); } catch { forgetInstance(id); }
  }
}

export async function supervise(instance, ctx) {
  await sweep(ctx, instance.id);
  let s;
  try { s = await ensureSession(ctx, instance); } catch (e) {
    ctx.logger?.warn?.({ code: e?.code ?? 'error' }, 'home-assistant: configuration de session invalide');
    return { status: 'down' };
  }
  if (!s) return undefined; // instance désactivée : session fermée, rien à rapporter
  const st = s.status();
  if (st.state === 'live') return { status: 'ok' };
  if (st.state === 'auth_failed') return { status: 'down' };
  return { status: Date.now() - st.since > DOWN_AFTER_MS ? 'down' : 'degraded' };
}
