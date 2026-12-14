import { useCallback, useEffect, useState } from 'react';
import { apiFetch, useModuleEvents } from '@ologicos/sdk';
import type { LayoutDoc, TopoGraph } from './types';

const API = '/api/modules/network-topology';
export const EMPTY_LAYOUT: LayoutDoc = { positions: {}, manualNodes: [], manualEdges: [], groups: [], collapsed: [], layoutMode: 'hierarchical', rev: 0 };

export interface GraphQuery { vlan: string | null; hide: string[]; hideWifi: boolean; hideOffline?: boolean; infraOnly?: boolean }

/** Graphe corrélé (calculé côté serveur) ; se rafraîchit sur l'événement `network-topology.rebuilt`. */
export function useTopology(instanceId: string | undefined, q: GraphQuery) {
  const [graph, setGraph] = useState<TopoGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const key = `${q.vlan ?? ''}|${q.hide.join(',')}|${q.hideWifi}|${!!q.hideOffline}|${!!q.infraOnly}`;

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (q.vlan) p.set('vlan', q.vlan);
    if (q.hide.length) p.set('hide', q.hide.join(','));
    if (q.hideWifi) p.set('hideWifi', 'true');
    if (q.hideOffline) p.set('hideOffline', 'true');
    if (q.infraOnly) p.set('infraOnly', 'true');
    try { setGraph(await apiFetch<TopoGraph>(`${API}/graph?${p}`)); setError(null); } catch (e) { setError((e as Error).message || 'error'); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => { void load(); }, [load]);
  useModuleEvents('network-topology', instanceId, (e) => { if (e.type === 'network-topology.rebuilt') void load(); });
  const rebuild = useCallback(async () => { await apiFetch(`${API}/rebuild`, { method: 'POST' }); await load(); }, [load]);
  return { graph, error, loading, reload: load, rebuild };
}

export function useLayout() {
  const [layout, setLayout] = useState<LayoutDoc>(EMPTY_LAYOUT);
  const [conflict, setConflict] = useState(false);
  useEffect(() => { apiFetch<LayoutDoc>(`${API}/layout`).then(setLayout).catch(() => {}); }, []);
  const save = useCallback(async (next: LayoutDoc) => {
    try { const saved = await apiFetch<LayoutDoc>(`${API}/layout`, { method: 'PUT', json: { ...next, rev: layout.rev } }); setLayout(saved); setConflict(false); return true; } catch { setConflict(true); return false; }
  }, [layout.rev]);
  const reloadLayout = useCallback(async () => { setLayout(await apiFetch<LayoutDoc>(`${API}/layout`)); setConflict(false); }, []);
  return { layout, setLayout, save, conflict, reloadLayout };
}

export async function searchNode(q: string) {
  return apiFetch<{ found: boolean; node?: string; path?: string[]; pathEdges?: [string, string][]; candidates?: string[] }>(`${API}/search?q=${encodeURIComponent(q)}`);
}

/** Importe en 1 clic un voisin LLDP/CDP découvert (nœud manuel du layout global). */
export const importNode = (key: string) => apiFetch<{ key: string; role: string }>(`${API}/nodes/${encodeURIComponent(key)}/import`, { method: 'POST' });
