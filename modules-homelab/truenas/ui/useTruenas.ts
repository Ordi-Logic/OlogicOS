import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'truenas';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Vdev { type: string; status: string | null; disks: string[] }
export interface Scan { function: string | null; state: string | null; percentage: number | null; errors: number; start: string | null; end: string | null }
export interface Pool {
  id: number | null; name: string; status: string; healthy: boolean; size: number | null; allocated: number | null; free: number | null;
  pct: number | null; fragmentation: number | null; scan: Scan | null;
  topology: { data: Vdev[]; cache: Vdev[]; log: Vdev[]; spare: Vdev[]; special: Vdev[]; dedup: Vdev[] };
}
export interface Disk { name: string; model: string | null; serial: string | null; size: number | null; type: 'HDD' | 'SSD' | 'NVMe'; tempC: number | null; pool: string | null; smart: 'PASSED' | 'FAILED' | null }
export interface Service { id: number | null; name: string; enabled: boolean; state: string }
export interface Share { id: number | null; name?: string | null; path: string | null; enabled: boolean; comment: string | null }
export interface Task { kind: 'replication' | 'cloudsync'; id: number; name: string; enabled: boolean; state: string; lastRun: string | null; error: string | null }
export interface AlertItem { id: string; level: 'critical' | 'warning' | 'info'; rawLevel: string | null; message: string; klass: string | null; dismissed: boolean; datetime: string | null }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string;
  system: { version: string | null; flavor: 'scale' | 'core'; hostname: string | null; cpuModel: string | null; ramTotal: number | null; uptimeSec: number | null; load1: number | null } | null;
  memory: { total: number | null; used: number | null; arc: number | null };
  pools: Pool[]; disks: Disk[]; maxTempC: number | null; services: Service[]; shares: { smb: Share[]; nfs: Share[] };
  replication: Task[]; cloudsync: Task[]; alerts: AlertItem[]; alertCounts: { critical: number; warning: number; info: number; total: number };
  unavailable: { section: string; code: string }[];
}
export interface DatasetRow { id: string; pool: string; type: 'FILESYSTEM' | 'VOLUME'; used: number | null; available: number | null; quota: number | null; compression: string | null; compressRatio: number | null }
export interface SnapRow { id: string; dataset: string; name: string; created: string | null; used: number | null }

const THROTTLE_MS = 2000;

/** Dernier snapshot, rechargé (throttle 2 s) à chaque événement `truenas.metrics` de l'instance. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const [lastEventAt, setLastEventAt] = useState(0);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const l = await apiFetch<{ snapshot: Snapshot | null }>(`${base(instanceId)}/latest`);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setError(false);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true; setSnapshot(null); setError(false);
    void load();
    return () => { alive.current = false; };
  }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type !== 'truenas.metrics') return;
    setLastEventAt(Date.now());
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await load();
  }, [instanceId, load]);
  return { snapshot, setSnapshot, error, lastEventAt, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Exécute une action serveur ; expose l'état occupé et le code d'erreur (jamais de message brut). */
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

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const errText = (t: TFunction, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

/** Classes (tokens sémantiques) d'un badge d'état de pool : ONLINE cyan, DEGRADED ambre, le reste rouge. */
export const poolTone = (status: string) => (status === 'ONLINE' ? 'border-hud-primary text-hud-primary' : status === 'DEGRADED' ? 'border-hud-warn text-hud-warn' : 'border-hud-danger text-hud-danger');
export const tempTone = (c: number | null) => (c === null ? 'text-hud-muted' : c > 50 ? 'text-hud-danger' : c > 45 ? 'text-hud-warn' : 'text-hud-ok');

export function fmtBytes(n: number | null | undefined, lang = 'fr'): string {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let v = n; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toLocaleString(lang, { maximumFractionDigits: v >= 100 || i === 0 ? 0 : 1 })} ${units[i]}`;
}
export function fmtUptime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} j ${h} h` : h > 0 ? `${h} h ${m} min` : `${m} min`;
}
