import { useEffect, useMemo } from 'react';
import { onEvent, subscribe } from '../../sdk/socket';
import { useInstances } from '../../sdk/data';
import { useDesktop } from '../../store/desktop';
import { alertLevels, useDesktopAlertsStore, type DesktopAlertLevel } from '../../store/desktopAlerts';

/**
 * Alimente le registre d'alertes du bureau (événements `warning`+ reçus par tous les sockets ; événements `*recovered*` pour lever,
 * d'où l'abonnement aux modules épinglés sur n'importe quel bureau, y compris ceux dont la grille n'est pas montée).
 * À monter une seule fois (Desktop).
 */
export function useDesktopAlertsFeed(): void {
  const desktops = useDesktop((s) => s.desktops);
  const modules = useMemo(() => [...new Set(desktops.flatMap((d) => d.widgets.map((w) => w.moduleId)))].sort(), [desktops]);
  const key = modules.join(',');
  useEffect(() => {
    const offs = (key ? key.split(',') : []).map((m) => subscribe(m));
    return () => offs.forEach((off) => off());
  }, [key]);
  useEffect(() => onEvent((e) => { useDesktopAlertsStore.getState().ingest(e); }), []);
}

/** Niveau d'alerte par bureau (état des instances + événements non acquittés). */
export function useDesktopAlertLevels(): Map<string, DesktopAlertLevel> {
  const desktops = useDesktop((s) => s.desktops);
  const alerts = useDesktopAlertsStore((s) => s.alerts);
  const { data: instances = [] } = useInstances();
  return useMemo(() => alertLevels(desktops, Object.values(alerts), instances), [desktops, alerts, instances]);
}
