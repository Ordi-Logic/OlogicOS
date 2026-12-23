import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '@ologicos/sdk';
import { base } from '../useDocker';

export const sbase = (id: string) => `${base(id)}/swarm`;

export interface SwarmInfo {
  state: string; active: boolean; isManager: boolean; nodeId: string | null; nodeAddr: string | null; clusterId: string | null; nodes: number | null; managers: number | null;
  autolock: boolean; remoteManagers: { nodeId: string; addr: string }[];
  nodeCount?: number; nodesDown?: number; downNodes?: string[]; serviceCount?: number; servicesDegraded?: number; degradedServices?: string[];
}
export interface SwarmNode { id: string; hostname: string | null; role: 'manager' | 'worker' | null; availability: string | null; state: string | null; addr: string | null; leader: boolean; reachability: string | null; labels: Record<string, string>; engineVersion: string | null; os: string | null; arch: string | null; cpus: number | null; memBytes: number | null }
export interface SwarmService {
  id: string; name: string; stack: string | null; image: string; mode: 'replicated' | 'global'; replicas: number | null; desired: number | null; running: number | null; degraded: boolean;
  ports: { published: number | null; target: number; protocol: string; mode: string }[]; updatedAt: string | null; updateState: string | null; rollbackable: boolean;
}
export interface SwarmTask { id: string; nodeId: string | null; slot: number | null; state: string | null; desired: string | null; message: string; error: string | null; image: string; updatedAt: string | null }
export interface SwarmStack { name: string; services: number; degraded: number }
export interface SwarmRes { id: string; name: string; labels: Record<string, string>; createdAt: string | null }
export interface SwarmNet { id: string; name: string; driver: string; scope: string; attachable: boolean; internal: boolean; ingress: boolean; encrypted: boolean; subnets: string[]; stack: string | null }

/** Charge une liste Swarm (`GET /swarm/<path>`) ; l'erreur est un code serveur (jamais un message brut). */
export function useSwarmList<T>(instanceId: string, path: string, key: string, enabled = true) {
  const [items, setItems] = useState<T[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const alive = useRef(true);
  const reload = useCallback(async () => {
    if (!enabled) return;
    try { const r = await apiFetch<Record<string, T[]>>(`${sbase(instanceId)}/${path}`); if (alive.current) { setItems(r[key] ?? []); setError(null); } }
    catch (e) { if (alive.current) setError(e instanceof ApiError ? e.message : 'error'); }
    finally { if (alive.current) setLoading(false); }
  }, [instanceId, path, key, enabled]);
  useEffect(() => { alive.current = true; void reload(); return () => { alive.current = false; }; }, [reload]);
  return { items, error, loading, reload };
}
