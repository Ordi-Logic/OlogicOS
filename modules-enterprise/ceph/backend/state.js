// État mémoire par instance : dernier instantané + statut précédent (événements sur transition seulement).
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) { s = { snapshot: null, lastAt: 0, prevStatus: null, prevHealth: null, downOsds: new Set(), capacityHigh: false, flags: null }; states.set(id, s); }
  return s;
}
export const forget = (id) => { states.delete(String(id)); };

/** Trace d'audit des actions (événement persistant). Jamais de secret dans `target`. */
export function audit(ctx, instance, action, target, result, userId) {
  ctx.events.emit('ceph.action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}
