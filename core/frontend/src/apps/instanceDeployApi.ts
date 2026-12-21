import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../auth/session';

export interface DeployTarget { kind: 'ssh' | 'docker'; instanceId: string; name: string; host: string | null; module: string }
export interface I18nText { fr: string; en: string }
export interface DeployParam { key: string; type: 'string' | 'number' | 'boolean' | 'select'; label: I18nText; default?: string | number | boolean; required?: boolean; min?: number; max?: number; options?: string[]; consent?: I18nText }
export interface DeployRecipe { params?: DeployParam[]; docker?: object; native?: { apt?: object; dnf?: object; script?: string } }
export type DeployMethod = 'docker' | 'native';
export interface DeployState { id: string; moduleId: string; name: string; kind: 'ssh' | 'docker'; target: string; status: 'running' | 'completed' | 'failed'; step: string; percent: number; code: string | null; instanceId: string | null; cleanable: boolean; manual: I18nText | null; log: string[] }
export interface DeployBody { moduleId: string; method?: DeployMethod; name: string; confirm: true; visibility?: 'private' | 'shared'; params: Record<string, string | number | boolean>; target: { kind: 'ssh' | 'docker'; instanceId: string } }

const BASE = '/api/instances/deploy';
export const useInstanceDeployTargets = (moduleId: string, enabled: boolean) => useQuery({ queryKey: ['instance-deploy-targets', moduleId], queryFn: () => apiFetch<{ items: DeployTarget[]; methods?: DeployMethod[] }>(`${BASE}/targets?moduleId=${encodeURIComponent(moduleId)}`), enabled });
/** Suivi d'un déploiement : interrogé toutes les 2 s tant qu'il tourne. */
export const useInstanceDeployState = (id: string | null) => useQuery({
  queryKey: ['instance-deploy', id], enabled: !!id, queryFn: () => apiFetch<DeployState>(`${BASE}/${id}`),
  refetchInterval: (q) => (q.state.data?.status === 'running' || !q.state.data ? 2_000 : false),
});
export function useInstanceDeployActions() {
  const qc = useQueryClient();
  const start = useMutation({ mutationFn: (b: DeployBody) => apiFetch<{ deploymentId: string }>(BASE, { method: 'POST', json: b }) });
  const cleanup = useMutation({ mutationFn: (id: string) => apiFetch<DeployState>(`${BASE}/${id}/cleanup`, { method: 'POST' }), onSuccess: (_d, id) => qc.invalidateQueries({ queryKey: ['instance-deploy', id] }) });
  return { start, cleanup };
}
