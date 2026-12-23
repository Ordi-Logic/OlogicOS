import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError, useInstances, useModuleEvents } from '@ologicos/sdk';

export const MODULE = 'network-scanner';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export type Risk = 'info' | 'low' | 'medium' | 'high';
export interface Port { port: number; protocol: string; serviceName: string; category: string; detectedApp: string | null; banner: string | null; webUrl: string | null; riskLevel: Risk; firstSeenAt: string | null }
export interface Host {
  instanceId: string; ip: string; hostname: string | null; macAddress: string | null; macReason?: 'not-local-segment' | 'unresolved' | null; vendor: string | null; status: 'online' | 'offline';
  firstSeenAt: string | null; lastSeenAt: string | null; latencyMs: number | null; isTrusted: boolean; customLabel: string; notes: string; openPorts: Port[];
  dhcp?: { name: string | null; type: 'reserved' | 'dynamic' | null; port: string | null; device: string | null } | null;
}
export interface Change { at: string; type: string; ip: string; port: number | null; detail: Record<string, unknown> | null; instanceId?: string }
export interface Progress { percent: number; hostsFound: number; scannedHosts?: number; totalHosts?: number; servicesFound?: number }
export type ServiceStatus = 'unmanaged' | 'managed' | 'ignored';
export interface Service {
  instanceId: string; ip: string; hostname: string | null; port: number; scheme: string; app: string; version: string | null; category: string;
  targetModuleId: string; confidence: 'high' | 'low'; suggestedName: string; prefill: { name?: string; config?: Record<string, unknown> };
  status: ServiceStatus; managedBy: { instanceId: string; name: string } | null;
}
export type FilterKey = 'all' | 'online' | 'untrusted' | 'risky';

export const isRisky = (h: Host) => h.openPorts.some((p) => p.riskLevel === 'high');
export const isNew = (h: Host) => !h.isTrusted && !!h.firstSeenAt && Date.now() - Date.parse(h.firstSeenAt) < 86_400_000;
export const displayName = (h: Host) => h.customLabel || h.dhcp?.name || h.hostname || '';

export function applyFilter(hosts: Host[], filter: FilterKey, q: string): Host[] {
  const needle = q.trim().toLowerCase();
  return hosts.filter((h) => {
    if (filter === 'online' && h.status !== 'online') return false;
    if (filter === 'untrusted' && h.isTrusted) return false;
    if (filter === 'risky' && !isRisky(h)) return false;
    if (!needle) return true;
    return [h.ip, h.hostname, h.dhcp?.name, h.dhcp?.port, h.customLabel, h.macAddress, h.vendor, ...h.openPorts.flatMap((p) => [p.serviceName, p.detectedApp, String(p.port)])].some((v) => v && v.toLowerCase().includes(needle));
  });
}

/** N'affiche un lien que pour http(s) : la valeur vient du serveur mais on ne fait jamais confiance à un schéma arbitraire. */
export const safeUrl = (u: string | null | undefined) => (u && /^https?:\/\/[^\s"'<>]+$/.test(u) ? u : null);

export const post = <T,>(url: string, json: unknown = {}) => apiFetch<T>(url, { method: 'POST', json });
export const errCode = (e: unknown) => (e instanceof ApiError ? e.message : 'error');

/** Hôtes de plusieurs instances, rechargés (throttle 2 s) à la fin d'un scan ou sur changement. */
export function useInventory(ids: string[]) {
  const [hosts, setHosts] = useState<Host[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const last = useRef(0);
  const key = ids.join(',');
  const load = useCallback(async () => {
    last.current = Date.now();
    const res = await Promise.allSettled(ids.map((id) => apiFetch<{ hosts: Host[] }>(`${base(id)}/hosts`).then((r) => r.hosts.map((h) => ({ ...h, instanceId: id })))));
    if (!alive.current) return;
    setHosts(res.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])));
    setError(res.length > 0 && res.every((r) => r.status === 'rejected'));
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { alive.current = true; setLoaded(false); void load(); return () => { alive.current = false; }; }, [load]);
  useModuleEvents(MODULE, ids.length === 1 ? ids[0] : undefined, (e) => {
    if (!e.type.startsWith('network-scanner.') || e.type.endsWith('scan-progress') || e.type.endsWith('.action')) return;
    if (e.instanceId && !ids.includes(e.instanceId)) return;
    if (Date.now() - last.current >= 2000) void load();
  });
  return { hosts, setHosts, loaded, error, reload: load };
}

/** Progression temps réel (Socket.io) + état initial (un scan peut déjà tourner à l'ouverture). */
export function useScanProgress(ids: string[]) {
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const key = ids.join(',');
  useEffect(() => {
    let live = true;
    setProgress({});
    for (const id of ids) {
      apiFetch<{ running: { percent: number; hostsFound: number } | null }>(`${base(id)}/scan`).then((r) => {
        if (live && r.running) setProgress((p) => ({ ...p, [id]: { percent: r.running!.percent, hostsFound: r.running!.hostsFound } }));
      }).catch(() => undefined);
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useModuleEvents(MODULE, ids.length === 1 ? ids[0] : undefined, (e) => {
    const id = e.instanceId;
    if (!id || !ids.includes(id)) return;
    if (e.type === 'network-scanner.scan-progress') setProgress((p) => ({ ...p, [id]: { percent: Number(e.payload.percent) || 0, hostsFound: Number(e.payload.hostsFound) || 0, scannedHosts: Number(e.payload.scannedHosts) || 0, totalHosts: Number(e.payload.totalHosts) || 0, servicesFound: Number(e.payload.servicesFound) || 0 } }));
    else if (e.type === 'network-scanner.scan-complete') setProgress((p) => { const { [id]: _gone, ...rest } = p; return rest; });
  });
  const running = Object.keys(progress).length > 0;
  const vals = Object.values(progress);
  const percent = vals.length ? Math.round(vals.reduce((s, v) => s + v.percent, 0) / vals.length) : 0;
  const sum = (k: 'scannedHosts' | 'totalHosts' | 'servicesFound') => vals.reduce((n, v) => n + (v[k] ?? 0), 0);
  return { progress, running, percent, scannedHosts: sum('scannedHosts'), totalHosts: sum('totalHosts'), servicesFound: sum('servicesFound'), markStarted: (id: string) => setProgress((p) => ({ ...p, [id]: p[id] ?? { percent: 0, hostsFound: 0 } })) };
}

/** Lance un scan sur chaque instance (409 « déjà en cours » toléré). Retourne le premier code d'erreur éventuel. */
export async function startScans(ids: string[], mark: (id: string) => void, profile?: 'ologicos' | 'full'): Promise<string | null> {
  let first: string | null = null;
  await Promise.all(ids.map(async (id) => {
    try { await post(`${base(id)}/scan`, profile ? { profile } : {}); mark(id); } catch (e) { const c = errCode(e); if (c !== 'scan_in_progress' && !first) first = c; }
  }));
  return first;
}

/** Services OlogicOS détectés (dédupliqués avec les instances configurées) ; rechargés quand un scan se termine, qu'un service est trouvé ou que le parc d'instances change. */
export function useServices(ids: string[]) {
  const [services, setServices] = useState<Service[]>([]);
  const [modules, setModules] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const { data: all = [] } = useInstances();
  const alive = useRef(true);
  const last = useRef(0);
  const key = ids.join(',');
  const fleet = all.map((i) => `${i.id}:${i.enabled}`).join(',');
  const load = useCallback(async () => {
    last.current = Date.now();
    const res = await Promise.allSettled(ids.map((id) => apiFetch<{ services: Omit<Service, 'instanceId'>[]; modules: Record<string, string> }>(`${base(id)}/services`).then((r) => ({ id, r }))));
    if (!alive.current) return;
    setServices(res.flatMap((x) => (x.status === 'fulfilled' ? x.value.r.services.map((s) => ({ ...s, instanceId: x.value.id })) : [])));
    setModules(Object.assign({}, ...res.map((x) => (x.status === 'fulfilled' ? x.value.r.modules : {}))));
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load, fleet]);
  useModuleEvents(MODULE, ids.length === 1 ? ids[0] : undefined, (e) => {
    if (e.instanceId && !ids.includes(e.instanceId)) return;
    if ((e.type.endsWith('scan-complete') || e.type.endsWith('service-found')) && Date.now() - last.current >= 2000) void load();
  });
  return { services, modules, loaded, reload: load };
}

export const setServiceIgnored = (s: Service, ignored: boolean) =>
  apiFetch(`${base(s.instanceId)}/services/ignore`, { method: ignored ? 'POST' : 'DELETE', json: { ip: s.ip, port: s.port, targetModuleId: s.targetModuleId } });
