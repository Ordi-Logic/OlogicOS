import { randomUUID } from 'node:crypto';
import { currentOrigin } from './causality.js';

export const SEVERITIES = ['info', 'warning', 'error', 'critical'];

/**
 * Bus d'événements interne. Enveloppe normalisée :
 * { id, type, ts, severity, moduleId, instanceId, payload, persist }
 * Les écouteurs sont isolés : une exception chez l'un n'affecte ni l'émetteur ni les autres.
 */
export function createBus({ onError = () => {}, transient = null } = {}) {
  const byType = new Map();
  const any = new Set();

  const call = (fn, event) => {
    try {
      Promise.resolve(fn(event)).catch(onError);
    } catch (e) {
      onError(e);
    }
  };

  return {
    transient,
    emit(ev) {
      if (!ev || typeof ev.type !== 'string' || !ev.type) throw new Error('Événement : type requis');
      // Les clés `undefined` sont ignorées : elles ne doivent pas écraser les valeurs par défaut.
      const given = Object.fromEntries(Object.entries(ev).filter(([, v]) => v !== undefined));
      const event = {
        id: randomUUID(), ts: new Date(), severity: 'info', moduleId: null, instanceId: null,
        payload: {}, persist: false, ...given,
      };
      // Causalité : si l'émission a lieu dans une exécution d'automatisation, on propage { runId, depth }.
      const origin = currentOrigin();
      if (origin && !event.origin) Object.defineProperty(event, 'origin', { value: origin, enumerable: false });
      if (!SEVERITIES.includes(event.severity)) throw new Error(`Sévérité invalide : ${event.severity}`);
      if (event.instanceId != null) event.instanceId = String(event.instanceId);
      // Redémarrage / mise à jour en cours : le résultat de la mise à jour elle-même n'est jamais différé.
      const until = event.type.startsWith('system.update.') ? null : transient?.until();
      if (until) event.transientUntil = until;
      for (const fn of byType.get(event.type) ?? []) call(fn, event);
      for (const fn of any) call(fn, event);
      return event;
    },
    on(type, fn) {
      if (!byType.has(type)) byType.set(type, new Set());
      byType.get(type).add(fn);
      return () => byType.get(type)?.delete(fn);
    },
    onAny(fn) {
      any.add(fn);
      return () => any.delete(fn);
    },
  };
}
