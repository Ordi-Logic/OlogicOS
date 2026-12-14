import { useMemo } from 'react';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../auth/session';
import { useModules, useInstances } from '../../sdk/data';
import { useDesktopAlertsStore } from '../../store/desktopAlerts';
import { useTranslation } from 'react-i18next';
import { bySeverity, incidentSources, normalizeIncident, type ModuleIncident, type RawIncident } from './model';

const base = (moduleId: string, path: string) => `/api/modules/${encodeURIComponent(moduleId)}${path}`;

/** Incidents ouverts des modules qui déclarent `ui.pocket.incidents` (sondés ; rafraîchis par les événements temps réel via `invalidate`). */
export function usePocketIncidents() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const { data: modules = [] } = useModules();
  const sources = useMemo(() => incidentSources(modules), [modules]);
  const results = useQueries({
    queries: sources.map((m) => ({
      queryKey: ['pocket-incidents', m.id],
      queryFn: () => apiFetch<RawIncident[]>(base(m.id, m.manifest!.ui!.pocket!.incidents!.list)),
      refetchInterval: 15_000,
      retry: 1,
    })),
  });
  const incidents = useMemo<ModuleIncident[]>(
    () => results.flatMap((r, i) => (Array.isArray(r.data) ? r.data.map((x) => ({ ...normalizeIncident(x, lang), moduleId: sources[i]!.id })) : [])).sort(bySeverity),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [results.map((r) => r.dataUpdatedAt).join(','), sources, lang],
  );
  return { incidents, hasSource: sources.length > 0 };
}

/** Acquittement d'un incident côté serveur du module (partagé entre appareils). */
export function useAckIncident() {
  const qc = useQueryClient();
  const { data: modules = [] } = useModules();
  return useMutation({
    mutationFn: async (i: ModuleIncident) => {
      const tpl = modules.find((m) => m.id === i.moduleId)?.manifest?.ui?.pocket?.incidents?.ack;
      if (!tpl) throw new Error('no_ack');
      return apiFetch(base(i.moduleId, tpl.replace(':id', encodeURIComponent(i.id))), { method: 'POST', json: {} });
    },
    onSuccess: (_r, i) => qc.invalidateQueries({ queryKey: ['pocket-incidents', i.moduleId] }),
  });
}

/** Exécution d'une action rapide : le serveur résout l'outil depuis le manifeste (aucun nom d'outil n'est fourni par le client). */
export function useRunAction() {
  return useMutation({
    mutationFn: (a: { moduleId: string; actionId: string; confirmed?: boolean }) => apiFetch<{ ok: boolean }>('/api/pocket/actions', { method: 'POST', json: a }),
  });
}

/** Santé globale : incidents ouverts, sinon instances en défaut, sinon alertes temps réel non acquittées. */
export function usePocketHealth() {
  const { incidents, hasSource } = usePocketIncidents();
  const { data: instances = [] } = useInstances();
  const alerts = useDesktopAlertsStore((s) => s.alerts);
  const failing = instances.filter((i) => i.enabled && (i.status === 'down' || i.status === 'degraded')).length;
  const liveAlerts = Object.values(alerts).filter((a) => !a.acked).length;
  // Priorité : incidents du module dédié ; à défaut, instances en défaut, puis alertes temps réel non acquittées.
  const count = incidents.length || failing || liveAlerts;
  const critical = incidents.some((i) => i.severity === 'critical' || i.severity === 'error') || instances.some((i) => i.enabled && i.status === 'down')
    || Object.values(alerts).some((a) => !a.acked && (a.severity === 'error' || a.severity === 'critical'));
  return { count, critical, incidents, hasSource };
}

