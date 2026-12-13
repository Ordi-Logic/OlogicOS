import { create } from 'zustand';
import type { Desktop, Instance, Severity, SystemEvent, WidgetEntry } from '../types';

export type DesktopAlertLevel = 'warning' | 'error';

/** Alerte active d'une instance, déduite des événements temps réel (`warning`+), levée par un événement `*recovered*`. */
export interface AlertRec {
  key: string; moduleId: string; instanceId: string | null; severity: Exclude<Severity, 'info'>;
  type: string; ts: string; /** Événement d'origine (texte du bandeau d'alertes). */ event: SystemEvent;
  /** Acquittée localement sur cet appareil (le serveur n'expose pas d'acquittement par identifiant d'événement temps réel). */ acked: boolean;
}

interface AlertsStore {
  alerts: Record<string, AlertRec>;
  /** Retourne l'alerte créée/mise à jour, ou null si l'événement n'en est pas une (ou lève une alerte). */
  ingest: (e: SystemEvent) => AlertRec | null;
  ack: (key: string) => void;
  reset: () => void;
}

const keyOf = (moduleId: string, instanceId: string | null) => `${moduleId}|${instanceId ?? ''}`;
export const isRecovery = (type: string) => type.includes('recovered');

export const useDesktopAlertsStore = create<AlertsStore>((set, get) => ({
  alerts: {},
  ingest(e) {
    if (!e.moduleId) return null;
    const key = keyOf(e.moduleId, e.instanceId);
    if (isRecovery(e.type)) {
      if (key in get().alerts) set((s) => { const rest = { ...s.alerts }; delete rest[key]; return { alerts: rest }; });
      return null;
    }
    if (e.severity === 'info') return null;
    const rec: AlertRec = { key, moduleId: e.moduleId, instanceId: e.instanceId, severity: e.severity, type: e.type, ts: e.ts, event: e, acked: false };
    set((s) => ({ alerts: { ...s.alerts, [key]: rec } }));
    return rec;
  },
  ack: (key) => set((s) => (s.alerts[key] ? { alerts: { ...s.alerts, [key]: { ...s.alerts[key]!, acked: true } } } : s)),
  reset: () => set({ alerts: {} }),
}));

export const isCritical = (a: Pick<AlertRec, 'severity'>) => a.severity === 'error' || a.severity === 'critical';

/** Le widget concerne-t-il cette instance ? (`instanceId` null = événement de module : concerne tout widget du module.) */
export function widgetMatches(w: WidgetEntry, moduleId: string, instanceId: string | null): boolean {
  if (w.moduleId !== moduleId) return false;
  if (!instanceId || w.mode === 'aggregate') return true;
  const target = w.targetInstanceId ?? w.instanceId;
  if (w.displayMode === 'single' || (!w.displayMode && target)) return !target || target === instanceId;
  if (w.includedInstanceIds?.length) return w.includedInstanceIds.includes(instanceId);
  return true;
}

/**
 * Niveau d'alerte de chaque bureau : état des instances (`down` ⇒ rouge, `degraded` ⇒ ambre) + alertes d'événements non acquittées.
 * Les bureaux sans alerte sont absents du résultat.
 */
export function alertLevels(
  desktops: readonly Desktop[], alerts: readonly AlertRec[], instances: readonly Pick<Instance, 'id' | 'moduleId' | 'status'>[],
): Map<string, DesktopAlertLevel> {
  const out = new Map<string, DesktopAlertLevel>();
  const raise = (id: string, lvl: DesktopAlertLevel) => { if (out.get(id) !== 'error') out.set(id, lvl); };
  for (const d of desktops) {
    for (const i of instances) {
      if (i.status !== 'down' && i.status !== 'degraded') continue;
      if (d.widgets.some((w) => widgetMatches(w, i.moduleId, i.id))) raise(d.id, i.status === 'down' ? 'error' : 'warning');
    }
    for (const a of alerts) {
      if (a.acked) continue;
      if (d.widgets.some((w) => widgetMatches(w, a.moduleId, a.instanceId))) raise(d.id, isCritical(a) ? 'error' : 'warning');
    }
  }
  return out;
}

/** Bureaux concernés par une alerte donnée. */
export const desktopsOfAlert = (desktops: readonly Desktop[], a: Pick<AlertRec, 'moduleId' | 'instanceId'>) =>
  desktops.filter((d) => d.widgets.some((w) => widgetMatches(w, a.moduleId, a.instanceId)));
