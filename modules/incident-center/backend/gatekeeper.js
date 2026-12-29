// Alert Gatekeeper : applique la politique d'alerte de l'instance (cœur : `ctx.alerts.resolve`) AVANT la création d'un incident.
//   enabled=false      → l'événement est ignoré silencieusement (ni incident, ni notification)
//   cooldownMinutes    → ignoré si un incident identique a été résolu depuis moins de N minutes
//   severityOverride   → remplace la sévérité classée
//   consecutiveCount>1 → « observation » persistée ; confirmée (incident créé) si aucun rétablissement n'arrive pendant
//                        (N−1) × intervalle de polling (les modules n'émettent qu'au changement d'état : on compte le temps, pas les émissions)
// Fail-open : toute erreur de lecture de politique laisse passer l'alerte (jamais de perte d'alerte). Aucune E/S hors `store`.
import { fingerprintOf } from './classify.js';

const PAYLOAD_MAX_JSON = 16_384;

/** Streak affiché : 1 à la première détection, +1 par intervalle écoulé, plafonné à N. */
export const streakOf = (elapsedMs, intervalSec, required) => Math.min(required, Math.floor(Math.max(0, elapsedMs) / (intervalSec * 1000)) + 1);
/** Délai de confirmation depuis la première détection. */
export const confirmDelayMs = (required, intervalSec) => Math.max(0, required - 1) * intervalSec * 1000;

/** Instantané sérialisable d'un événement (borné) pour rejouer l'ingestion à la confirmation. */
function snapshot(ev) {
  let payload = ev.payload ?? {};
  try { if (JSON.stringify(payload).length > PAYLOAD_MAX_JSON) payload = { entity: payload.entity ?? null, summary: String(payload.summary ?? '').slice(0, 500) }; } catch { payload = {}; }
  return { type: ev.type, severity: ev.severity ?? 'info', moduleId: ev.moduleId ?? null, instanceId: ev.instanceId ?? null, payload, ts: ev.ts ?? null, transientUntil: ev.transientUntil ?? null };
}

export function createGatekeeper(ctx, store, { now = () => Date.now(), log = () => {} } = {}) {
  const stats = { droppedByPolicy: 0, droppedByCooldown: 0, observed: 0, confirmed: 0, reset: 0 };
  const resolve = async (moduleId, instanceId, type) => {
    if (!ctx.alerts?.resolve) return null;
    try { return await ctx.alerts.resolve(moduleId, instanceId, type); } catch (e) { log(e, 'incident-center policy'); return null; }
  };
  const keyOf = (ev, c) => `${ev.moduleId ?? String(ev.type).split('.')[0]}:${ev.instanceId ?? '-'}:${c.ruleKey}:${c.entityId}`;

  return {
    stats,
    /**
     * Décision pour une alerte SANS incident actif. Retourne { action: 'pass'|'drop'|'observe', c }.
     * `c` peut porter une sévérité surchargée.
     */
    async admit(ev, c) {
      const moduleId = String(ev.type.split('.')[0]);
      const instanceId = ev.instanceId ? String(ev.instanceId) : '-';
      const policy = await resolve(moduleId, instanceId, ev.type);
      if (!policy) return { action: 'pass', c };
      const key = keyOf({ ...ev, moduleId }, c);
      if (!policy.enabled) { await store.deletePending(key); stats.droppedByPolicy += 1; return { action: 'drop', c }; }
      const out = policy.severityOverride ? { ...c, severity: policy.severityOverride } : c;
      if (policy.cooldownMinutes > 0) {
        const since = new Date(now() - policy.cooldownMinutes * 60_000);
        const fp = fingerprintOf(moduleId, instanceId, c.ruleKey, c.entityId);
        if (await store.findResolvedSince(fp, since)) { await store.deletePending(key); stats.droppedByCooldown += 1; return { action: 'drop', c }; }
      }
      if (policy.consecutiveCount <= 1) { await store.deletePending(key); return { action: 'pass', c: out }; }
      const t = new Date(now());
      const prev = await store.getPending(key);
      await store.savePending({
        _id: key, moduleId, instanceId, eventType: ev.type, ruleKey: c.ruleKey, entityId: c.entityId, c: out, ev: snapshot(ev),
        required: policy.consecutiveCount, intervalSec: prev?.intervalSec ?? policy.intervalSec, firstSeenAt: prev?.firstSeenAt ?? t, lastSeenAt: t,
      });
      if (!prev) stats.observed += 1;
      return { action: 'observe', c: out };
    },

    /** Observations arrivées à échéance (à rejouer par le moteur) ; la politique courante est relue (réglage modifié entre-temps). */
    async due() {
      const out = [];
      for (const p of await store.listPending()) {
        const policy = await resolve(p.moduleId, p.instanceId, p.eventType);
        // Politique disparue (instance supprimée, alerte retirée du manifeste) : l'observation est abandonnée, jamais confirmée.
        if (!policy || !policy.enabled) { await store.deletePending(p._id); stats.droppedByPolicy += 1; continue; }
        const required = Math.min(p.required, policy.consecutiveCount);
        if (now() - +new Date(p.firstSeenAt) >= confirmDelayMs(required, p.intervalSec)) out.push({ ...p, required });
      }
      return out;
    },
    async confirmed(p) { await store.deletePending(p._id); stats.confirmed += 1; },

    /** Rétablissement : remise à zéro des observations de la règle (même sélection d'entités que la résolution d'incidents). */
    async reset({ moduleId, instanceId, ruleKey, entityId }) {
      const hit = (await store.listPending()).filter((p) => p.moduleId === moduleId && p.instanceId === instanceId && p.ruleKey === ruleKey
        && (entityId === '-' || p.entityId === entityId || p.entityId === '-'));
      for (const p of hit) { await store.deletePending(p._id); stats.reset += 1; }
      return hit.length;
    },
    /** Purge des observations d'une instance (instance supprimée / alerte désactivée). */
    async purgeInstance(instanceId) { for (const p of await store.listPending()) if (p.instanceId === String(instanceId)) await store.deletePending(p._id); },

    /** Vue publique des anomalies en observation. */
    async observing() {
      return (await store.listPending()).map((p) => {
        const elapsed = now() - +new Date(p.firstSeenAt);
        return {
          id: p._id, eventType: p.eventType, sourceModule: p.moduleId, sourceInstanceId: p.instanceId, sourceEntityId: p.entityId, severity: p.c?.severity ?? null,
          streak: streakOf(elapsed, p.intervalSec, p.required), required: p.required, intervalSec: p.intervalSec,
          firstSeenAt: p.firstSeenAt, confirmsAt: new Date(+new Date(p.firstSeenAt) + confirmDelayMs(p.required, p.intervalSec)).toISOString(),
        };
      }).sort((a, b) => +new Date(a.confirmsAt) - +new Date(b.confirmsAt));
    },
  };
}
