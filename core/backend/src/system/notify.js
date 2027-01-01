const RANK = { info: 0, warning: 1, error: 2, critical: 3 };
const COOLDOWN_MS = 5 * 60_000;
const RETRY_MS = 30_000; // après un échec d'envoi

/**
 * Alertes critiques du cœur → instance de notification PAR DÉFAUT du hub d'intégrations (`system_integrations`).
 * Plus aucun canal en dur : discord/slack/gotify/ntfy/telegram/webhook/voip-ms-bridge sont des drivers du hub.
 * Codes d'erreur génériques uniquement (NOT_CONFIGURED, DISABLED, TIMEOUT, FAILED…), jamais d'URL ni de secret.
 */
export function createNotifier({ settings, integrations, bus, log }) {
  const last = new Map(); // anti-tempête : une notification par (type, instance) et par fenêtre
  const facade = integrations.facadeFor('system');

  /** Envoie via l'instance par défaut (ou `instanceId`). Retourne `{ ok: true }` ou `{ ok: false, code }`. */
  const send = ({ title, text, severity = 'info', instanceId }) => facade.notify({ instanceId, severity, title, message: text });

  const stop = bus.onAny(async (ev) => {
    const n = settings.get().notifications;
    if (!n.enabled || !ev.type.startsWith('core.') || ev.type === 'core.settings.changed' || ev.type.startsWith('core.integration.')) return;
    if (RANK[ev.severity] < RANK[n.minSeverity]) return;
    if (ev.transientUntil && ev.severity === 'warning') return; // redémarrage / mise à jour en cours
    const key = `${ev.type}:${ev.instanceId ?? ''}`;
    if (Date.now() - (last.get(key) ?? 0) < COOLDOWN_MS) return;
    last.set(key, Date.now());
    if (last.size > 500) last.clear();
    const instanceName = settings.get().general.instanceName;
    const r = await send({ title: `${instanceName} — ${ev.severity}`, text: `${ev.type}${ev.moduleId ? ` (${ev.moduleId})` : ''}`, severity: ev.severity });
    if (!r.ok) {
      last.set(key, Date.now() - COOLDOWN_MS + RETRY_MS);
      log?.warn?.({ code: r.code }, 'Notification globale non envoyée');
    }
  });

  return { send, stop };
}
