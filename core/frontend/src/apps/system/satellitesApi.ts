import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../auth/session';

export type SatelliteStatus = 'online' | 'offline' | 'pending' | 'revoked';
export interface Satellite {
  id: string; name: string; siteLabel: string; status: SatelliteStatus; enrolled: boolean; version: string | null; outdated: boolean;
  /** Dernière mise à jour pilotée depuis la console. */
  update?: { step: string; status: 'running' | 'completed' | 'failed' | 'rolled_back'; percent: number; to: string | null; code: string | null; at: string } | null;
  /** Dernier déploiement poussé depuis la console. */
  deploy?: { step: string; status: 'running' | 'completed' | 'failed'; percent: number; kind: 'ssh' | 'docker'; target: string; code: string | null; at: string; log?: string[]; /** Conversion en maître secondaire (sinon : déploiement). */ action?: 'convert' } | null;
  /** Instance Docker déclarée liée : la console remplace le conteneur lors d'une mise à jour (repli sans webhook). */
  dockerHostId?: string | null;
  /** Installé avec le rôle `secondary` : peut être désigné maître secondaire. */
  masterCapable?: boolean;
  masterRole?: { priority: number; channelUrl: string; ownMongoUri: boolean } | null;
  hostInfo: { hostname: string; platform: string; arch: string; node: string; address?: string | null } | null; lastSeenAt: string | null; createdAt: string;
}
export interface DeployCommands { script: string; docker: string; compose: string }
export interface SatelliteList { available: boolean; channel?: { port: number; fingerprint: string | null }; items: Satellite[] }
export interface Deployment { enrollToken: string; deploy: DeployCommands; satellite?: Satellite }

export interface DeployTarget { kind: 'ssh' | 'docker'; instanceId: string; name: string; host: string | null; module: string }
export interface DeployBody { name: string; siteLabel?: string; masterUrl?: string; mode?: 'systemd' | 'pm2' | 'docker'; secondary?: boolean; confirm: true; target: { kind: 'ssh' | 'docker'; instanceId: string } }

const QK = ['system-satellites'];
const BASE = '/api/system/satellites';

/** Rafraîchi toutes les 10 s : le statut en ligne dépend du heartbeat du satellite. */
export const useSatellites = (enabled = true) => useQuery({ queryKey: QK, queryFn: () => apiFetch<SatelliteList>(BASE), refetchInterval: (q) => (q.state.data?.items?.some((x) => x.deploy?.status === 'running') ? 3_000 : 10_000), enabled })
export const useDeployTargets = (enabled: boolean) => useQuery({ queryKey: [...QK, 'deploy-targets'], queryFn: () => apiFetch<{ items: DeployTarget[] }>(`${BASE}/deploy-targets`), enabled });

export function useSatelliteActions() {
  const qc = useQueryClient();
  const opts = { onSuccess: () => qc.invalidateQueries({ queryKey: QK }) };
  return {
    create: useMutation({ mutationFn: (body: { name: string; siteLabel?: string; masterUrl?: string; secondary?: boolean }) => apiFetch<Deployment>(BASE, { method: 'POST', json: body }), ...opts }),
    newToken: useMutation({ mutationFn: ({ id, masterUrl }: { id: string; masterUrl?: string }) => apiFetch<Deployment>(`${BASE}/${id}/enroll-token`, { method: 'POST', json: masterUrl ? { masterUrl } : {} }), ...opts }),
    deploy: useMutation({ mutationFn: (body: DeployBody) => apiFetch<{ satellite: Satellite; deploymentId: string }>(`${BASE}/deploy`, { method: 'POST', json: body }), ...opts }),
    update: useMutation({ mutationFn: (id: string) => apiFetch<{ accepted: boolean; tag: string }>(`${BASE}/${id}/update`, { method: 'POST' }), ...opts }),
    linkDockerHost: useMutation({ mutationFn: ({ id, dockerHostId }: { id: string; dockerHostId: string | null }) => apiFetch<Satellite>(`${BASE}/${id}/docker-host`, { method: 'PUT', json: { dockerHostId } }), ...opts }),
    revoke: useMutation({ mutationFn: (id: string) => apiFetch<Satellite>(`${BASE}/${id}/revoke`, { method: 'POST' }), ...opts }),
    remove: useMutation({ mutationFn: ({ id, detach = false }: { id: string; detach?: boolean }) => apiFetch<void>(`${BASE}/${id}${detach ? '?detach=true' : ''}`, { method: 'DELETE' }), ...opts }),
  };
}

export interface MasterItem {
  id: string; kind: 'primary' | 'secondary'; name: string; active: boolean; online: boolean; ready: boolean; reasons: string[]; warnings: string[]; missingModules: string[];
  version: string | null; channelUrl: string | null; priority: number;
}
export interface MastersView { available: boolean; activeId: string | null; failback: boolean; failbackDelaySeconds: number; switchingTo: string | null; items: MasterItem[] }
export interface MasterRoleBody { priority?: number; channelUrl?: string; mongoUri?: string | null }

export interface ConvertBody { port: number; target: { kind: 'ssh'; instanceId: string } }
/** Commande de conversion à lancer soi-même : demandée seulement quand on l'affiche. */
export const useConvertCommand = (id: string, port: number, enabled: boolean) => useQuery({ queryKey: [...QK, 'convert-command', id, port], queryFn: () => apiFetch<{ command: string }>(`${BASE}/${id}/convert-command?port=${port}`), enabled, retry: false });

const MK = ['system-masters'];
export const useMasters = (enabled = true) => useQuery({ queryKey: MK, queryFn: () => apiFetch<MastersView>('/api/system/masters'), refetchInterval: (q) => (q.state.data?.switchingTo ? 2_000 : 10_000), enabled });

export function useMasterActions() {
  const qc = useQueryClient();
  const opts = { onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: MK }), qc.invalidateQueries({ queryKey: QK })]) };
  return {
    designate: useMutation({ mutationFn: ({ id, ...body }: MasterRoleBody & { id: string }) => apiFetch<MastersView>(`${BASE}/${id}/master-role`, { method: 'PUT', json: { ...body, confirm: true } }), ...opts }),
    undesignate: useMutation({ mutationFn: (id: string) => apiFetch<{ erased: boolean }>(`${BASE}/${id}/master-role`, { method: 'DELETE' }), ...opts }),
    convert: useMutation({ mutationFn: ({ id, ...body }: ConvertBody & { id: string }) => apiFetch<{ deploymentId: string }>(`${BASE}/${id}/convert`, { method: 'POST', json: { ...body, confirm: true } }), ...opts }),
    promote: useMutation({ mutationFn: (id: string) => apiFetch<{ requested: boolean }>('/api/system/masters/promote', { method: 'POST', json: { id, confirm: true } }), ...opts }),
    settings: useMutation({ mutationFn: (json: { failback?: boolean; failbackDelaySeconds?: number }) => apiFetch('/api/system/masters/settings', { method: 'PATCH', json }), ...opts }),
  };
}
