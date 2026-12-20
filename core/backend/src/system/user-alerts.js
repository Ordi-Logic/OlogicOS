import { canAccessModule } from '../auth/access.js';
import { canSee } from '../auth/ownership.js';

const RANK = { info: 0, warning: 1, error: 2, critical: 3 };
const COOLDOWN_MS = 5 * 60_000;
const USERS_TTL_MS = 30_000;
const SKIP = (type) => type === 'core.settings.changed' || type.startsWith('core.integration.'); // jamais d'alerte sur l'échec d'envoi d'une alerte
const LABEL = { fr: { warning: 'avertissement', error: 'erreur', critical: 'critique', alert: 'Alerte', event: 'Événement' }, en: { warning: 'warning', error: 'error', critical: 'critical', alert: 'Alert', event: 'Event' } };

/**
 * Alertes par courriel PERSONNELLES (« Mon profil › Notifications ») : chaque utilisateur qui a activé `notifications.email`
 * reçoit, à son adresse, les événements `warning`+ qu'il a le droit de voir (allowedModules, instances privées) dont la
 * sévérité atteint son seuil `notifications.minSeverity`. Envoi par l'instance courriel par défaut du hub d'intégrations.
 * Texte = type + module uniquement (jamais de payload : zéro fuite de secret). Anti-tempête : 1 courriel / (utilisateur, type, instance) / 5 min.
 */
export function createUserAlerts({ users, instances, integrations, settings, bus, log, now = Date.now }) {
  const facade = integrations.facadeFor('system');
  const last = new Map();
  let cache = { at: 0, list: [] };

  const subscribers = async () => {
    if (now() - cache.at > USERS_TTL_MS) {
      const all = await users.list();
      cache = { at: now(), list: all.filter((u) => u.isActive !== false && u.notifications?.email === true && u.email) };
    }
    return cache.list;
  };

  const privacy = async (ev) => (ev.instanceId ? instances.findById(String(ev.instanceId)).catch(() => null) : null);

  const stop = bus.onAny(async (ev) => {
    try {
      if (!ev?.type || SKIP(ev.type) || (RANK[ev.severity] ?? 0) < RANK.warning) return;
      const list = await subscribers();
      if (!list.length) return;
      const inst = await privacy(ev);
      const instanceName = settings?.get().general?.instanceName ?? 'OlogicOS';
      for (const u of list) {
        const min = RANK[u.notifications.minSeverity] ?? RANK.warning;
        if (RANK[ev.severity] < Math.max(min, RANK.warning)) continue;
        const actor = { _id: u._id, id: String(u._id), role: u.role, allowedModules: u.allowedModules ?? '*' };
        if (ev.moduleId && !canAccessModule(actor, ev.moduleId)) continue;
        if (ev.instanceId && (!inst || !canSee(actor, inst))) continue;
        const key = `${u._id}:${ev.type}:${ev.instanceId ?? ''}`;
        if (now() - (last.get(key) ?? 0) < COOLDOWN_MS) continue;
        last.set(key, now());
        if (last.size > 2000) last.clear();
        const L = LABEL[u.locale === 'en' ? 'en' : 'fr'];
        const sev = L[ev.severity] ?? ev.severity;
        const message = `${ev.type}${ev.moduleId ? ` (${ev.moduleId})` : ''}`;
        const r = await facade.email.send({ to: u.email, subject: `${instanceName} — ${L.alert} ${sev}`, hud: { title: `${L.alert} ${sev}`, message, severity: ev.severity, lang: u.locale === 'en' ? 'en' : 'fr', instanceName } });
        if (!r.ok) log?.warn?.({ code: r.code }, 'Alerte personnelle non envoyée');
      }
    } catch (e) { log?.warn?.({ code: e?.code ?? 'FAILED' }, 'Alertes personnelles : échec'); }
  });

  return { stop, invalidate: () => { cache = { at: 0, list: [] }; } };
}
