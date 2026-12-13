import { validateWebhookUrl } from './settings.js';

const RANK = { info: 0, warning: 1, error: 2, critical: 3 };
const COOLDOWN_MS = 5 * 60_000;
const CORE_PRINCIPAL = Object.freeze({ type: 'core', name: 'core-notifier', modules: ['*'], readOnly: false });

/**
 * Canal de notification global du cœur : webhook Discord / Slack / Gotify / ntfy, ou pont SMS via le module voip-ms
 * s'il est chargé (appel d'outil MCP interne, aucun import en dur). Codes d'erreur génériques uniquement : jamais d'URL
 * ni de secret dans les journaux, les réponses ou l'audit.
 */
export function createNotifier({ settings, connectors, toolRuntime, registry, bus, log }) {
  const last = new Map(); // anti-tempête : une notification par (type, instance) et par fenêtre

  function payloadFor(channel, title, text) {
    switch (channel) {
      case 'discord': return { json: { content: `**${title}**\n${text}`.slice(0, 1900) } };
      case 'slack': return { json: { text: `*${title}*\n${text}`.slice(0, 3000) } };
      case 'gotify': return { json: { title, message: text, priority: 8 } };
      case 'ntfy': return { body: text, headers: { title: title.slice(0, 200), priority: '5', 'content-type': 'text/plain' } };
      default: return null;
    }
  }

  /** Envoie un message. Retourne `{ ok: true }` ou `{ ok: false, code }` (NOT_CONFIGURED, INVALID_TARGET, TIMEOUT, FAILED…). */
  async function send({ title, text }) {
    const n = settings.get().notifications;
    try {
      if (n.channel === 'voipms') {
        if (!registry?.get('voip-ms') || registry.get('voip-ms').status !== 'loaded') return { ok: false, code: 'MODULE_UNAVAILABLE' };
        if (!n.voipmsInstanceId || !n.smsTo) return { ok: false, code: 'NOT_CONFIGURED' };
        const r = await toolRuntime.callTool(CORE_PRINCIPAL, 'voip_ms_send_sms', { instanceId: n.voipmsInstanceId, destination: n.smsTo, message: `${title}: ${text}`.slice(0, 600) });
        return r.isError || !r.found ? { ok: false, code: 'FAILED' } : { ok: true };
      }
      const url = settings.getNotificationUrl();
      if (!url) return { ok: false, code: 'NOT_CONFIGURED' };
      if (validateWebhookUrl(url)) return { ok: false, code: 'INVALID_TARGET' };
      const p = payloadFor(n.channel, title, text);
      const res = await connectors.rest.request({ url, method: 'POST', timeoutMs: 8000, maxBytes: 64 * 1024, ...p });
      return res.ok ? { ok: true } : { ok: false, code: 'FAILED' };
    } catch (e) {
      return { ok: false, code: e?.code === 'TIMEOUT' ? 'TIMEOUT' : 'FAILED' };
    }
  }

  // Alertes critiques du cœur → canal global (si activé et au-dessus du seuil de sévérité).
  const stop = bus.onAny(async (ev) => {
    const n = settings.get().notifications;
    if (!n.enabled || !ev.type.startsWith('core.') || ev.type === 'core.settings.changed') return;
    if (RANK[ev.severity] < RANK[n.minSeverity]) return;
    const key = `${ev.type}:${ev.instanceId ?? ''}`;
    if (Date.now() - (last.get(key) ?? 0) < COOLDOWN_MS) return;
    last.set(key, Date.now());
    if (last.size > 500) last.clear();
    const instanceName = settings.get().general.instanceName;
    const r = await send({ title: `${instanceName} — ${ev.severity}`, text: `${ev.type}${ev.moduleId ? ` (${ev.moduleId})` : ''}` });
    if (!r.ok) log?.warn?.({ code: r.code }, 'Notification globale non envoyée');
  });

  return { send, stop };
}
