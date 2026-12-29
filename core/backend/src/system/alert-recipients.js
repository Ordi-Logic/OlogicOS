import { canAccessModule } from '../auth/access.js';
import { canSee } from '../auth/ownership.js';

export const RANK = { info: 0, warning: 1, error: 2, critical: 3 };
// `core.integration.*` : jamais d'alerte sur l'échec d'envoi d'une alerte.
export const isAlertable = (ev) => !!ev?.type && !(ev.transientUntil && ev.severity === 'warning') && (RANK[ev.severity] ?? 0) >= RANK.warning && ev.type !== 'core.settings.changed' && !ev.type.startsWith('core.integration.');

/**
 * Destinataires d'un événement parmi `users` (courriels et push personnels) : seuil `notifications.minSeverity`,
 * modules autorisés (groupes compris) et instances privées.
 */
export function createRecipientFilter({ instances, groupResolver }) {
  return async (ev, users) => {
    if (!users.length) return [];
    const inst = ev.instanceId ? await instances.findById(String(ev.instanceId)).catch(() => null) : null;
    const out = [];
    for (const u of users) {
      const min = RANK[u.notifications?.minSeverity] ?? RANK.warning;
      if (RANK[ev.severity] < Math.max(min, RANK.warning)) continue;
      const effective = groupResolver ? await groupResolver.apply(u) : u;
      const actor = { _id: u._id, id: String(u._id), role: u.role, allowedModules: effective.allowedModules ?? '*' };
      if (ev.moduleId && !canAccessModule(actor, ev.moduleId)) continue;
      if (ev.instanceId && (!inst || !canSee(actor, inst))) continue;
      out.push(u);
    }
    return out;
  };
}
