import { useCallback, useMemo, useState } from 'react';
import { useModuleEvents } from '../../sdk/socket';
import type { Instance, Severity, SystemEvent } from '../../types';

export type AlertLevel = 'warning' | 'error';
const levelOf = (s: Severity): AlertLevel | null => (s === 'warning' ? 'warning' : s === 'error' || s === 'critical' ? 'error' : null);

/**
 * Niveau d'alerte par instance : état (`degraded`/`down`) + événements temps réel `warning`+
 * (levés par un événement `*recovered*` ou par le retour de l'instance à `ok`).
 */
export function useInstanceAlerts(moduleId: string, instances: Instance[]): Map<string, AlertLevel> {
  const [fromEvents, setFromEvents] = useState<Record<string, AlertLevel>>({});
  const onEvent = useCallback((e: SystemEvent) => {
    const id = e.instanceId;
    if (!id) return;
    if (e.type.includes('recovered')) {
      setFromEvents((m) => { if (!(id in m)) return m; const rest = { ...m }; delete rest[id]; return rest; });
      return;
    }
    const lvl = levelOf(e.severity);
    if (lvl) setFromEvents((m) => (m[id] === lvl ? m : { ...m, [id]: lvl }));
  }, []);
  useModuleEvents(moduleId, undefined, onEvent);

  return useMemo(() => {
    const out = new Map<string, AlertLevel>();
    for (const i of instances) {
      const fromStatus: AlertLevel | null = i.status === 'down' ? 'error' : i.status === 'degraded' ? 'warning' : null;
      const ev = i.status === 'ok' ? undefined : fromEvents[i.id];
      const lvl = fromStatus === 'error' || ev === 'error' ? 'error' : fromStatus ?? ev;
      if (lvl) out.set(i.id, lvl);
    }
    return out;
  }, [instances, fromEvents]);
}
