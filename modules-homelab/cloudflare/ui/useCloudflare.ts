import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'cloudflare';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Zone { id: string; name: string; status: string; paused: boolean; plan: string; nameServers: string[]; records?: number | null }
export interface DnsRecord { id: string; type: string; name: string; content: string; ttl: number; proxied: boolean; proxiable: boolean; priority?: number; comment: string | null; modifiedOn: string | null }
export interface Tunnel { id: string; name: string; status: 'healthy' | 'degraded' | 'down' | 'inactive' | 'unknown'; connections: { colo: string; originIp: string; version: string }[] }
export interface DdnsResult { name: string; type: string; status: string; from?: string; ip?: string; code?: string }
export interface Ddns { ts: string; ip: { ipv4: string | null; ipv6: string | null }; results: DdnsResult[]; error: string | null }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; token: { status: string; expiresOn: string | null } | null;
  zones: Zone[]; tunnels: Tunnel[] | null; ddns: Ddns | null;
  counts: { zones: number; activeZones: number; records: number; tunnels: number | null; tunnelsDown: number | null; ddnsRecords: number };
  unavailable: { section: string; code: string }[];
}

export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'PTR'] as const;
const THROTTLE_MS = 2000;

/** Dernier snapshot, rechargé (throttle 2 s) à chaque événement de l'instance. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const last = useRef(0);
  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const l = await apiFetch<{ snapshot: Snapshot | null }>(`${base(instanceId)}/latest`);
      if (alive.current) { setSnapshot(l.snapshot); setError(false); }
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);
  useEffect(() => { alive.current = true; setSnapshot(null); setError(false); void load(); return () => { alive.current = false; }; }, [load]);
  useModuleEvents(MODULE, instanceId, () => { if (Date.now() - last.current >= THROTTLE_MS) void load(); });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await load();
  }, [instanceId, load]);
  return { snapshot, error, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Action serveur : état occupé + code d'erreur (jamais de message brut). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); return undefined; } finally { setBusy(false); }
  }, []);
  return { run, busy, error };
}

export const post = <T,>(url: string, json?: unknown) => apiFetch<T>(url, { method: 'POST', json: json ?? {} });
export const patch = <T,>(url: string, json: unknown) => apiFetch<T>(url, { method: 'PATCH', json });
export const put = <T,>(url: string, json: unknown) => apiFetch<T>(url, { method: 'PUT', json });
export const del = <T,>(url: string) => apiFetch<T>(url, { method: 'DELETE' });

/** Charge une ressource GET de l'instance ; `null` pendant le chargement, `undefined` en erreur. */
export function useResource<T>(url: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null | undefined>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setData(null); setError(null);
    if (!url) return undefined;
    apiFetch<T>(url).then((d) => { if (alive) setData(d); }).catch((e) => { if (alive) { setData(undefined); setError(e instanceof ApiError ? e.message : 'error'); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, nonce, ...deps]);
  return { data, error, reload: () => setNonce((n) => n + 1) };
}

export const fmtInt = (n: number | null | undefined, lang: string) => (n === null || n === undefined ? '—' : n.toLocaleString(lang));
export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const errText = (t: TFunction, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
