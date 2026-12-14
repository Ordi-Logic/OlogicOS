import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../auth/session';

export type IntegrationCategory = 'notification' | 'email' | 'storage';
export interface DriverField { key: string; type: 'string' | 'number' | 'boolean' | 'select' | 'secret' | 'textarea'; required?: boolean; options?: string[]; default?: string | number | boolean; min?: number; max?: number; pattern?: string }
export interface DriverDef { driver: string; category: IntegrationCategory; fields: DriverField[] }
export interface LastTest { at: string; ok: boolean; latencyMs: number; code?: string }
export interface Integration {
  id: string; name: string; category: IntegrationCategory; driver: string; isDefault: boolean; enabled: boolean;
  config: Record<string, string | number | boolean>; lastTest: LastTest | null; createdAt: string; updatedAt: string;
}
export interface IntegrationOption { id: string; name: string; category: IntegrationCategory; driver: string; isDefault: boolean; enabled: boolean }

const QK = ['system-integrations'];
const BASE = '/api/system/integrations';

export const useIntegrations = () => useQuery({ queryKey: QK, queryFn: () => apiFetch<Integration[]>(BASE) });
export const useDrivers = () => useQuery({ queryKey: ['system-integration-drivers'], queryFn: () => apiFetch<DriverDef[]>(`${BASE}/drivers`), staleTime: Infinity });

/** Sélecteur d'instances (admin + operator, sans configuration) pour les UI des modules. */
export const useIntegrationOptions = (category?: IntegrationCategory) =>
  useQuery({ queryKey: ['integration-options', category ?? 'all'], queryFn: () => apiFetch<IntegrationOption[]>(`${BASE}/options${category ? `?category=${category}` : ''}`), staleTime: 30_000 });

export function useIntegrationActions() {
  const qc = useQueryClient();
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: QK }), qc.invalidateQueries({ queryKey: ['integration-options'] })]);
  const opts = { onSuccess: refresh };
  return {
    create: useMutation({ mutationFn: (body: Record<string, unknown>) => apiFetch<Integration>(BASE, { method: 'POST', json: body }), ...opts }),
    update: useMutation({ mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => apiFetch<Integration>(`${BASE}/${id}`, { method: 'PATCH', json: patch }), ...opts }),
    remove: useMutation({ mutationFn: (id: string) => apiFetch<void>(`${BASE}/${id}`, { method: 'DELETE' }), ...opts }),
    duplicate: useMutation({ mutationFn: (id: string) => apiFetch<Integration>(`${BASE}/${id}/duplicate`, { method: 'POST' }), ...opts }),
    makeDefault: useMutation({ mutationFn: (id: string) => apiFetch<Integration>(`${BASE}/${id}/default`, { method: 'POST' }), ...opts }),
    test: useMutation({ mutationFn: (id: string) => apiFetch<LastTest>(`${BASE}/${id}/test`, { method: 'POST' }), ...opts }),
  };
}
