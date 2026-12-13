import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'adguard-home';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Ranked { name: string; count: number }
export interface FilterList { id: string; name: string; url: string; kind: 'block' | 'allow'; enabled: boolean; rulesCount: number; lastUpdated: string | null; stale: boolean }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; version: string | null; running: boolean | null;
  protection: { enabled: boolean; pausedUntil: string | null } | null;
  kpi: { queries: number; blocked: number; filtered: number; malware: number; parental: number; blockedPct: number; avgMs: number | null } | null;
  series: { queries: number[]; blocked: number[] };
  top: { domains: Ranked[]; blocked: Ranked[]; clients: Ranked[]; upstreams: (Ranked & { avgMs: number | null })[] };
  filters: { enabled: boolean; rulesTotal: number; userRulesCount: number; lists: FilterList[] } | null;
  alerts: { kind: string; id?: string; severity: 'warning' | 'critical' }[]; unavailable: { section: string; code: string }[];
}
export type EntryState = 'allowed' | 'blocked' | 'rewritten' | 'cache';
export interface LogEntry { time: string; domain: string; qtype: string; client: string; clientName: string | null; state: EntryState; reason: string; rule: string | null; upstream: string | null; ms: number | null }
export interface Rewrite { domain: string; answer: string; enabled: boolean }
export interface SyncResult { instanceId: string; name?: string; ok: boolean; changed?: boolean; code?: string }

const THROTTLE_MS = 2000;

/** Dernier snapshot, rechargé (throttle 2 s) à chaque événement `adguard-home.metrics` de l'instance. */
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
    if (e.type !== 'adguard-home.metrics') return;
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
export const put = <T,>(url: string, json: unknown) => apiFetch<T>(url, { method: 'PUT', json });
export const del = <T,>(url: string) => apiFetch<T>(url, { method: 'DELETE' });

export const PAUSES = [60, 300, 900, 3600] as const;

/** Secondes restantes avant la fin de la pause (tick 1 s), `null` si pas de pause datée. */
export function useCountdown(pausedUntil: string | null | undefined) {
  const target = pausedUntil ? Date.parse(pausedUntil) : NaN;
  const calc = () => (Number.isFinite(target) ? Math.max(0, Math.ceil((target - Date.now()) / 1000)) : null);
  const [left, setLeft] = useState<number | null>(calc);
  useEffect(() => {
    setLeft(calc());
    if (!Number.isFinite(target)) return undefined;
    const timer = setInterval(() => setLeft(calc()), 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  return left;
}
export const fmtClock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
export const fmtInt = (n: number | null | undefined, lang: string) => (n === null || n === undefined ? '—' : n.toLocaleString(lang));

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const errText = (t: TFunction, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
