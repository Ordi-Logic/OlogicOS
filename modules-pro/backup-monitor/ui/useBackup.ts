import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'backup-monitor';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export type AssetState = 'healthy' | 'warning' | 'stale' | 'failed';
export type VerifyState = 'ok' | 'failed' | 'none' | 'na';
export interface Asset {
  assetId: string; name: string; assetType: string; source: string; store?: string | null; node?: string | null; taskKind?: string; taskId?: number;
  state: AssetState; reason: string | null; rpoAgeH: number | null; lastSuccessAt: string | null; lastRunAt: string | null; lastRunStatus: string | null;
  restorePoints: number | null; sizeBytes: number | null; verifyState: VerifyState; lastVerifyAt: string | null;
}
export interface Job {
  jobId: string; kind: string; status: 'ok' | 'warning' | 'failed' | 'running'; source: string; store?: string | null; node?: string | null; assetId?: string | null;
  startedAt: string | null; endedAt: string | null; durationSec: number | null; error: string | null;
}
export interface Datastore { store: string; totalB: number | null; usedB: number | null; availB: number | null; usedPct: number | null; dedupFactor: number | null; lastGcAt: string | null; alert: boolean }
export interface PveJob { id: string; enabled: boolean; schedule: string; storage: string; mode: string }
export interface Summary { total: number; healthy: number; warning: number; stale: number; failed: number; protected: number }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; maxBackupAgeHours: number; assets: Asset[]; jobs: Job[]; datastores: Datastore[]; summary: Summary;
  lastSuccessAt: string | null; unavailable: { section: string; code: string }[]; pveJobs?: PveJob[];
}

const THROTTLE_MS = 2000;

/** Dernier snapshot de l'instance ; rechargé (throttle 2 s) à chaque événement `backup-monitor.metrics`. */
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
      if (alive.current) { setSnapshot(l.snapshot); setError(false); }
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true; setSnapshot(null); setError(false);
    void load();
    return () => { alive.current = false; };
  }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type !== 'backup-monitor.metrics') return;
    setLastEventAt(Date.now());
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST' }).catch(() => undefined);
    await load();
  }, [instanceId, load]);
  return { snapshot, error, lastEventAt, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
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

export const stateText: Record<AssetState, string> = { healthy: 'text-hud-ok', warning: 'text-hud-warn', stale: 'text-hud-warn', failed: 'text-hud-danger' };
export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const jobText: Record<Job['status'], string> = { ok: 'text-hud-ok', warning: 'text-hud-warn', failed: 'text-hud-danger', running: 'text-hud-muted' };

type T = TFunction<'mod:backup-monitor'>;
export function fmtBytes(v: number | null | undefined, t: T): string {
  if (v === null || v === undefined) return '—';
  const u = ['b', 'kb', 'mb', 'gb', 'tb', 'pb'];
  let n = v; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i += 1; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${t(`unit.${u[i]}`)}`;
}
export const fmtDate = (iso: string | null | undefined, lang: string) => (iso ? new Date(iso).toLocaleString(lang) : '—');
export function fmtDuration(sec: number | null | undefined, t: T): string {
  if (sec === null || sec === undefined) return '—';
  const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = Math.floor(sec % 60);
  return h > 0 ? `${h} ${t('unit.hour')} ${m} ${t('unit.min')}` : m > 0 ? `${m} ${t('unit.min')} ${s} ${t('unit.sec')}` : `${s} ${t('unit.sec')}`;
}
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
/** Datastore principal = le plus rempli. */
export const mainStore = (s: Snapshot | null) => [...(s?.datastores ?? [])].sort((a, b) => (b.usedPct ?? -1) - (a.usedPct ?? -1))[0] ?? null;
/** Routes d'action du module : /api/modules/backup-monitor/:instanceId/<action>. */
export const actionUrl = (id: string, action: 'verify' | 'gc' | 'trigger') => `/api/modules/${MODULE}/${encodeURIComponent(id)}/${action}`;
