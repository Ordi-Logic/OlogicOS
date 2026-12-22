import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'immich';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Job { name: string; active: number; waiting: number; failed: number; delayed: number; paused: number; isActive: boolean; isPaused: boolean }
export interface UserUsage { userId: string | null; name: string | null; photos: number; videos: number; usageBytes: number; quotaBytes: number | null }
export interface Album { id: string; name: string | null; assetCount: number; shared: boolean; owner: string | null; sharedWith: number; updatedAt: string | null }
export interface ImmichUser { id: string; name: string | null; email: string | null; isAdmin: boolean; status: string | null; quotaBytes: number | null; usageBytes: number | null }
export interface Library { id: string; name: string | null; assetCount: number; importPaths: number; refreshedAt: string | null }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string;
  server: { version: string | null; build: string | null; nodejs: string | null; ffmpeg: string | null; licensed: boolean };
  storage: { sizeBytes: number | null; usedBytes: number | null; availableBytes: number | null; usagePct: number | null } | null;
  stats: { photos: number; videos: number; usageBytes: number; users: UserUsage[] } | null;
  jobs: Job[]; jobTotals: { active: number; waiting: number; failed: number };
  unavailable: { section: string; code: string }[];
}

const THROTTLE_MS = 2000;

/** Dernier snapshot, rechargé (throttle 2 s) à chaque événement `immich.metrics` de l'instance. */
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
    if (e.type !== 'immich.metrics') return;
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await load();
  }, [instanceId, load]);
  return { snapshot, setSnapshot, error, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Charge une liste à la demande (albums, utilisateurs, bibliothèques). */
export function useList<T>(instanceId: string, path: string, key: string) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const r = await apiFetch<Record<string, T[]>>(`${base(instanceId)}/${path}`); setItems(r[key] ?? []); setError(null); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'error'); }
  }, [instanceId, path, key]);
  useEffect(() => { setItems(null); void load(); }, [load]);
  return { items, error, reload: load };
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

export const send = <T,>(method: string, url: string, json?: unknown) => apiFetch<T>(url, { method, json: json ?? {} });

export const fmtBytes = (n: number | null | undefined, lang: string) => {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let v = n; let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toLocaleString(lang, { maximumFractionDigits: i ? 1 : 0 })} ${u[i]}`;
};
export const fmtNum = (n: number | null | undefined, lang: string) => (n === null || n === undefined ? '—' : n.toLocaleString(lang));
export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const errText = (t: TFunction, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
