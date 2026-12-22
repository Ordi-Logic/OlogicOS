import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'ceph';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Check { code: string; severity?: string; message?: string }
export interface Snapshot {
  status: InstanceStatus; at: number; error?: string; health?: string; checks?: Check[];
  osd?: { total: number; up: number; in: number; down: number[] };
  mon?: { total: number; quorum: number };
  pg?: { total: number; clean: number; states: Record<string, number> };
  capacity?: { totalBytes: number; usedBytes: number; usedPct: number | null; warnPct: number };
  perf?: { readBytesSec: number; writeBytesSec: number; readOpsSec: number; writeOpsSec: number };
}

const THROTTLE_MS = 2000;

/** Dernier instantané ; rechargé (throttle 2 s) à chaque événement `ceph.metrics`. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [readOnly, setReadOnly] = useState(true);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const l = await apiFetch<{ snapshot: Snapshot | null; readOnlyMode: boolean }>(`${base(instanceId)}/latest`);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setReadOnly(l.readOnlyMode !== false); setError(false);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => { alive.current = true; setSnapshot(null); void load(); return () => { alive.current = false; }; }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type === `${MODULE}.metrics` && Date.now() - last.current >= THROTTLE_MS) void load();
  });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await load();
  }, [instanceId, load]);
  return { snapshot, readOnly, error, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Charge une ressource à la demande (osds, pools, flags…). */
export function useResource<T = Record<string, unknown>>(instanceId: string, resource: string) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ items: T[] }>(`${base(instanceId)}/r/${resource}`);
      setItems(Array.isArray(r.items) ? r.items : []); setError(null);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); }
  }, [instanceId, resource]);
  useEffect(() => { setItems(null); void load(); }, [load]);
  return { items, error, reload: load };
}

/** Exécute une mutation ; expose l'état occupé et le code d'erreur (jamais de message brut). */
export function useAction(instanceId: string, onDone?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (action: string, body: Record<string, unknown>) => {
    setBusy(true); setError(null);
    try { await apiFetch(`${base(instanceId)}/actions/${action}`, { method: 'POST', json: body }); onDone?.(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'error'); }
    finally { setBusy(false); }
  }, [instanceId, onDone]);
  return { run, busy, error };
}

export const fmtBytes = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
};
export const pctClass = (p: number | null | undefined) => (p == null ? 'text-hud-muted' : p >= 90 ? 'text-hud-danger' : p >= 75 ? 'text-hud-warn' : 'text-hud-ok');
export const healthClass = (h?: string) => (h === 'HEALTH_OK' ? 'text-hud-ok' : h === 'HEALTH_WARN' ? 'text-hud-warn' : h ? 'text-hud-danger' : 'text-hud-muted');
