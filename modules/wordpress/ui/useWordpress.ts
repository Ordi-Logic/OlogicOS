import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'wordpress';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Counts { posts: number | null; drafts: number | null; pages: number | null; pendingComments: number | null; plugins: number | null; activePlugins: number | null }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; latencyMs: number; counts: Counts;
  site: { title: string; description: string; url: string } | null;
  me: { user: string; roles: string[]; canPublish: boolean; canManage: boolean };
  unavailable: { section: string; code: string }[];
}
export interface Post { id: number; title: string; status: string; date: string | null; link: string; excerpt: string }
export interface Comment { id: number; post: number; author: string; date: string | null; status: string; excerpt: string }
export interface Plugin { plugin: string; name: string; version: string; status: 'active' | 'inactive'; author: string }
export interface Paged<T> { items: T[]; total: number; totalPages: number }
export type TestResult = { ok: true; user: string; roles: string[]; latencyMs: number } | { ok: false; error: string };

export const POST_STATUSES = ['any', 'publish', 'draft', 'pending', 'private', 'future', 'trash'] as const;
const THROTTLE_MS = 2000;

/** Dernier instantané, rechargé (throttle 2 s) à chaque événement de l'instance. */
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
export const put = <T,>(url: string, json: unknown) => apiFetch<T>(url, { method: 'PUT', json });
export const del = <T,>(url: string) => apiFetch<T>(url, { method: 'DELETE' });

/** Charge une ressource GET de l'instance ; `null` pendant le chargement, `undefined` en erreur. */
export function useResource<T>(url: string | null) {
  const [data, setData] = useState<T | null | undefined>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setData(null); setError(null);
    if (!url) return undefined;
    apiFetch<T>(url).then((d) => { if (alive) setData(d); }).catch((e) => { if (alive) { setData(undefined); setError(e instanceof ApiError ? e.message : 'error'); } });
    return () => { alive = false; };
  }, [url, nonce]);
  return { data, error, reload: () => setNonce((n) => n + 1) };
}

export const errText = (t: TFunction, code: string | null | undefined) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
