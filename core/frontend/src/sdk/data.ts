import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../auth/session';
import type { Instance, ModuleInfo, SystemEvent } from '../types';

export type EventRow = SystemEvent & { _id?: string; eventId?: string };

export const keys = {
  modules: ['modules'] as const,
  instances: (moduleId?: string) => ['instances', moduleId ?? 'all'] as const,
  events: (severity: string) => ['events', severity] as const,
};

export function useModules() {
  return useQuery({ queryKey: keys.modules, queryFn: () => apiFetch<ModuleInfo[]>('/api/modules'), staleTime: 30_000 });
}

export function useInstances(moduleId?: string) {
  return useQuery({
    queryKey: keys.instances(moduleId),
    queryFn: () => apiFetch<Instance[]>(`/api/instances${moduleId ? `?moduleId=${encodeURIComponent(moduleId)}` : ''}`),
    staleTime: 10_000,
    refetchInterval: 15_000, // l'état des instances évolue sans événement dédié
  });
}

export function useEvents(severity: string, moduleId = '', limit = 100) {
  return useQuery({
    queryKey: [...keys.events(severity), moduleId, limit],
    queryFn: () => apiFetch<EventRow[]>(`/api/events?limit=${limit}${severity ? `&severity=${severity}` : ''}${moduleId ? `&moduleId=${encodeURIComponent(moduleId)}` : ''}`)
      .then((rows) => rows.map((r) => ({ ...r, id: r.eventId ?? r._id ?? `${r.ts}-${r.type}` }))),
  });
}

export function useRefreshInstances() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['instances'] });
}

