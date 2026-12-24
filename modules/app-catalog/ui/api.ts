import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiFetch } from '@ologicos/sdk';

export const MODULE_ID = 'app-catalog';
export const API = `/api/modules/${MODULE_ID}`;
export const NS = `mod:${MODULE_ID}`;

export interface Text { fr: string; en: string }
export type Method = 'docker' | 'compose' | 'native' | 'windows';
export type TargetKind = 'docker' | 'ssh' | 'lxc' | 'windows';
export type Platform = 'docker' | 'linux' | 'lxc' | 'windows';
export type Source = 'module' | 'builtin' | 'custom';
export const METHODS: Method[] = ['docker', 'compose', 'native', 'windows'];
export const PLATFORMS: Platform[] = ['docker', 'linux', 'lxc', 'windows'];
export type Value = string | number | boolean;
export interface Param { key: string; type: 'string' | 'number' | 'boolean' | 'select'; label: Text; default?: Value; required?: boolean; min?: number; max?: number; options?: string[]; pattern?: string; consent?: Text }
export interface Generated { key: string; kind: 'password' | 'token'; length?: number }
export interface Ready { type?: 'tcp' | 'none'; portKey?: string; timeoutSec?: number }
export type InstanceMap = Record<string, Value>;
export interface PackageStep { preInstall?: string[]; packages: string[] }
export interface DockerMethod { image: string; tag: string; ports?: { container: number; protocol?: 'tcp' | 'udp'; key: string }[]; volumes?: { name: string; path: string }[]; env?: Record<string, string>; command?: string[]; ready?: Ready }
export interface ComposeMethod { yaml: string; env?: Record<string, string>; ready?: Ready; requiresDockerSocket?: boolean }
export interface NativeMethod { apt?: PackageStep; dnf?: PackageStep; script?: { url: string }; detect?: string | string[]; services?: string[]; setup?: string[]; ready?: Ready; instanceMap?: InstanceMap }
export interface Installer { url: string; sha256: string; type: 'msi' | 'exe'; args?: string[] }
export interface WindowsMethod { installer?: Installer; detect?: string[]; services?: string[]; openPorts?: string[]; setup?: string[]; ready?: Ready; instanceMap?: InstanceMap }
export interface Recipe {
  docker?: DockerMethod; compose?: ComposeMethod; native?: NativeMethod; windows?: WindowsMethod; params?: Param[]; generated?: Generated[]; instanceMap?: InstanceMap;
  postDeploy?: object[]; lxc?: { cores?: number; memoryMiB?: number; diskGiB?: number }; draft?: boolean; manual?: Text; url?: string; username?: string;
}
export interface AppEntry {
  id: string; source: Source; appId: string; moduleId: string | null; name: Text; description: Text; icon: string; category: string; status: 'draft' | 'published'; rev: number | null;
  methods: Method[]; platforms: Record<Platform, boolean>; moduleLoaded: boolean; moduleAllowed: boolean; manageable: boolean; requiresDockerSocket: boolean; basedOn?: string | null; updatedAt?: string; updatedBy?: string | null;
}
export interface AppDetail extends AppEntry { recipe: Recipe }
export interface Target { kind: TargetKind; instanceId: string; name: string; host: string | null; module: string }
export interface Deployment {
  id: string; appId: string; recipeId: string; appName: Text | null; name: string; kind: TargetKind; target: string; method: Method; status: 'running' | 'completed' | 'failed'; step: string; percent: number; code: string | null;
  managed: boolean; instanceId: string | null; moduleId: string | null; access: string | null; vault: { id: string; label: string }[]; warning: string | null; manual: Text | null; cleanable: boolean; at: string; userName?: string | null; log?: string[];
}
export interface LxcOptions { nodes: string[]; node: string; storages: { rootdir: { storage: string }[] }; bridges: string[]; templates: string[] }
export interface LxcBody { node: string; ostemplate: string; storage: string; bridge: string; password: string; cores: number; memory: number; diskGiB: number; vlan?: number; ip?: string; gw?: string }
export interface DeployBody { recipeId: string; rev: number | null; name: string; confirm: true; createInstance: boolean; visibility?: 'private' | 'shared'; method: Method; params: Record<string, Value>; lxc?: LxcBody; target: { kind: TargetKind; instanceId: string } }
export interface ModuleField { key: string; type: string; required: boolean; secret: boolean; default: unknown; options: unknown; label: string | null }
export interface LinkableModule { moduleId: string; name: Text; icon: string | null; singleton: boolean; fields: ModuleField[] }
export interface Issue { path: string; code: string; detail: string | number | null }
export interface Validation { ok: boolean; errors: Issue[]; warnings: Issue[]; preview: Partial<Record<Method, string>> | null }
export interface RecipeDoc { name: Text; description: Text; icon: string; category: string; moduleId: string | null; status: 'draft' | 'published'; recipe: Recipe }

export const QK = { recipes: [MODULE_ID, 'recipes'] as const, deployments: [MODULE_ID, 'deployments'] as const };
export const useApps = () => useQuery({ queryKey: QK.recipes, queryFn: () => apiFetch<{ items: AppEntry[] }>(`${API}/recipes`).then((r) => r.items) });
export const useApp = (id: string | null) => useQuery({ queryKey: [...QK.recipes, id], enabled: !!id, staleTime: 0, gcTime: 0, queryFn: () => apiFetch<AppDetail>(`${API}/recipes/${encodeURIComponent(id!)}`) });
export const useTargets = (id: string) => useQuery({ queryKey: [MODULE_ID, 'targets', id], queryFn: () => apiFetch<{ items: Target[] }>(`${API}/targets?recipeId=${encodeURIComponent(id)}`).then((r) => r.items) });
export const useLinkableModules = () => useQuery({ queryKey: [MODULE_ID, 'modules'], queryFn: () => apiFetch<{ items: LinkableModule[] }>(`${API}/modules`).then((r) => r.items), staleTime: 60_000 });
export const useLxcOptions = (instanceId: string, node: string) => useQuery({
  queryKey: [MODULE_ID, 'lxc', instanceId, node], retry: false, placeholderData: keepPreviousData, // le formulaire reste affiché pendant le changement de nœud
  queryFn: () => apiFetch<LxcOptions>(`${API}/lxc/${encodeURIComponent(instanceId)}/options${node ? `?node=${encodeURIComponent(node)}` : ''}`),
});
export const useDeployments = (enabled = true) => useQuery({
  queryKey: QK.deployments, enabled, queryFn: () => apiFetch<{ items: Deployment[] }>(`${API}/deployments`).then((r) => r.items),
  refetchInterval: (q) => (q.state.data?.some((d) => d.status === 'running') ? 3_000 : 30_000),
});
/** Suivi d'un déploiement : interrogé toutes les 2 s tant qu'il tourne. */
export const useDeployment = (id: string | null) => useQuery({
  queryKey: [...QK.deployments, id], enabled: !!id, queryFn: () => apiFetch<Deployment>(`${API}/deployments/${id}`),
  refetchInterval: (q) => (q.state.data && q.state.data.status !== 'running' ? false : 2_000),
});
export function useActions() {
  const qc = useQueryClient();
  const recipes = () => qc.invalidateQueries({ queryKey: QK.recipes });
  const deployments = () => qc.invalidateQueries({ queryKey: QK.deployments });
  return {
    deploy: useMutation({ mutationFn: (json: DeployBody) => apiFetch<{ deploymentId: string }>(`${API}/deployments`, { method: 'POST', json }), onSuccess: deployments }),
    cleanup: useMutation({ mutationFn: (id: string) => apiFetch<Deployment>(`${API}/deployments/${id}/cleanup`, { method: 'POST' }), onSuccess: deployments }),
    duplicate: useMutation({ mutationFn: (id: string) => apiFetch<AppDetail>(`${API}/recipes/${encodeURIComponent(id)}/duplicate`, { method: 'POST' }), onSuccess: recipes }),
    remove: useMutation({ mutationFn: (id: string) => apiFetch(`${API}/recipes/${encodeURIComponent(id)}`, { method: 'DELETE' }), onSuccess: recipes }),
    save: useMutation({
      mutationFn: ({ id, rev, doc }: { id: string | null; rev: number | null; doc: RecipeDoc }) => (id ? apiFetch<AppDetail>(`${API}/recipes/${encodeURIComponent(id)}`, { method: 'PUT', json: { ...doc, rev } }) : apiFetch<AppDetail>(`${API}/recipes`, { method: 'POST', json: doc })),
      onSuccess: recipes,
    }),
    validate: useMutation({ mutationFn: (json: { moduleId: string | null; recipe: Recipe }) => apiFetch<Validation>(`${API}/recipes/validate`, { method: 'POST', json }) }),
  };
}

export const text = (v: Text | null | undefined, lng: string) => (lng?.startsWith('en') ? v?.en : v?.fr) ?? '';
export const errCode = (e: unknown) => (e instanceof ApiError ? (e.code ?? e.message) : 'generic');
const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export interface Filters { query: string; category: string; platform: Platform | 'all'; source: Source | 'all'; moduleId: string | null }
export const NO_FILTER: Filters = { query: '', category: 'all', platform: 'all', source: 'all', moduleId: null };
export function filterApps(list: AppEntry[], f: Filters): AppEntry[] {
  const q = fold(f.query.trim());
  return list.filter((e) => (f.category === 'all' || e.category === f.category) && (f.platform === 'all' || e.platforms[f.platform]) && (f.source === 'all' || e.source === f.source) && (!f.moduleId || e.moduleId === f.moduleId)
    && (!q || fold([e.appId, e.name.fr, e.name.en, e.description.fr, e.description.en].join(' ')).includes(q)));
}

/** Méthodes possibles sur une machine, la préférée en premier : conteneur sur une machine existante, natif dans un LXC neuf. */
export function methodsFor(kind: TargetKind, methods: Method[]): Method[] {
  const order: Record<TargetKind, Method[]> = { docker: ['docker', 'compose'], ssh: ['docker', 'compose', 'native'], lxc: ['native', 'docker', 'compose'], windows: ['windows'] };
  return order[kind].filter((m) => methods.includes(m));
}
/** Paramètres utiles à la méthode choisie (ex. la version de l'image ne sert pas à l'installateur Windows). Un consentement ou une valeur obligatoire sans défaut est toujours demandé. */
export function paramsFor(recipe: Recipe, method: Method): Param[] {
  const { docker, compose, native, windows, params = [], ...shared } = recipe;
  const used = JSON.stringify([{ docker, compose, native, windows }[method], shared]);
  return params.filter((p) => p.consent || (p.required && p.default === undefined) || used.includes(`{{param.${p.key}}}`) || new RegExp(`"(key|portKey)":"${p.key}"`).test(used) || (method === 'windows' && windows?.openPorts?.includes(p.key)));
}
