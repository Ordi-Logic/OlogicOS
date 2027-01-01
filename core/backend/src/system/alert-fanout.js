import { createRecipientFilter, isAlertable } from './alert-recipients.js';

const COOLDOWN_MS = 5 * 60_000;

/**
 * Distribution des alertes vers un transport porté par un module (permission `notifications:deliver`, ex. téléphones appairés) :
 * mêmes destinataires, anti-répétition et contenu minimal que le Web Push (gravité, type, module : jamais de charge utile).
 *
 * `onAlert({ users, deliver })` : `users()` rend les identifiants des comptes abonnés, `deliver(userId, alerte)` envoie.
 * Retourne la fonction de désabonnement.
 */
export function createAlertFanout({ users, instances, bus, groupResolver, log, now = Date.now }) {
  const recipients = createRecipientFilter({ instances, groupResolver });
  return ({ users: subscribers, deliver }) => {
    const last = new Map();
    async function onEvent(ev) {
      if (!isAlertable(ev)) return;
      const ids = [...new Set((await subscribers()).map(String))];
      const accounts = (await Promise.all(ids.map((id) => users.findById(id)))).filter((u) => u && u.isActive !== false && u.serviceOnly !== true);
      for (const u of await recipients(ev, accounts)) {
        const key = `${u._id}:${ev.type}:${ev.instanceId ?? ''}`;
        if (now() - (last.get(key) ?? 0) < COOLDOWN_MS) continue;
        last.set(key, now());
        if (last.size > 2000) last.clear();
        // Un destinataire en échec ne prive pas les suivants.
        try { await deliver(String(u._id), { severity: ev.severity, type: ev.type, moduleId: ev.moduleId ?? null }); } catch (e) {
          log?.warn?.({ code: e?.code ?? 'FAILED' }, 'Distribution d’alerte : échec');
        }
      }
    }
    return bus.onAny((ev) => onEvent(ev).catch((e) => log?.warn?.({ code: e?.code ?? 'FAILED' }, 'Distribution d’alerte : échec')));
  };
}
