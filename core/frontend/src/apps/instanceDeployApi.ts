import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../auth/session';

export type DeployTargetKind = 'ssh' | 'docker' | 'lxc';
export interface LxcOptions { nodes: string[]; node: string; nextid: number | null; storages: { rootdir: { storage: string; availB: number | null }[] }; bridges: string[]; templates: string[] }
export interface LxcBody { node: string; ostemplate: string; storage: string; bridge: string; password: string; hostname?: string; vmid?: number; cores: number; memory: number; diskGiB: number; vlan?: number; ip?: string; gw?: string }
export interface DeployTarget { kind: DeployTargetKind; instanceId: string; name: string; host: string | null; module: string }
export interface I18nText { fr: string; en: string }
export interface DeployParam { key: string; type: 'string' | 'number' | 'boolean' | 'select'; label: I18nText; default?: string | number | boolean; required?: boolean; min?: number; max?: number; options?: string[]; consent?: I18nText }
export interface DeployRecipe { params?: DeployParam[]; docker?: object; lxc?: { cores?: number; memoryMiB?: number; diskGiB?: number }; native?: { apt?: object; dnf?: object; script?: string } }
export type DeployMethod = 'docker' | 'native';
export interface DeployState { id: string; moduleId: string; name: string; kind: DeployTargetKind; target: string; status: 'running' | 'completed' | 'failed'; step: string; percent: number; code: string | null; instanceId: string | null; cleanable: boolean; manual: I18nText | null; log: string[] }
export interface DeployBody { moduleId: string; method?: DeployMethod; name: string; confirm: true; visibility?: 'private' | 'shared'; params: Record<string, string | number | boolean>; lxc?: LxcBody; target: { kind: DeployTargetKind; instanceId: string } }

const BASE = '/api/instances/deploy';
export const useInstanceDeployTargets = (moduleId: string, enabled: boolean) => useQuery({ queryKey: ['instance-deploy-targets', moduleId], queryFn: () => apiFetch<{ items: DeployTarget[]; methods?: DeployMethod[] }>(`${BASE}/targets?moduleId=${encodeURIComponent(moduleId)}`), enabled });
export const useLxcOptions = (instanceId: string, node: string) => useQuery({
  queryKey: ['instance-deploy-lxc', instanceId, node], retry: false, placeholderData: keepPreviousData, // le formulaire reste affiché pendant le changement de nœud
  queryFn: () => apiFetch<LxcOptions>(`${BASE}/lxc/${encodeURIComponent(instanceId)}/options${node ? `?node=${encodeURIComponent(node)}` : ''}`),
});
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
