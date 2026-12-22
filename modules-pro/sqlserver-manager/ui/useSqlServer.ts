import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'sqlserver-manager';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;
export const enc = encodeURIComponent;

export interface BackupInfo { at: string | null; ageHours: number; sizeMb: number | null }
export interface FileInfo { name: string; type: string; sizeMb: number; usedMb: number | null }
export interface Database {
  id: number; name: string; state: string; recovery: string; compat: number | null; readOnly: boolean; system: boolean;
  dataMb: number; logMb: number; dataUsedMb: number | null; logUsedMb: number | null; dataUsedPct: number | null; logUsedPct: number | null; files: FileInfo[];
  backup: { full: BackupInfo | null; diff: BackupInfo | null; log: BackupInfo | null } | null; fullOverdue: boolean; fullLagHours: number | null;
}
export interface BlockNode {
  spid: number; blockedBy: number | null; waitType: string | null; waitMs: number; resource: string | null; db: string | null; login: string | null; host: string | null; app: string | null;
  status: string | null; openTran: number; command: string | null; sql: string | null; blockedCount: number; maxWaitMs: number; cycle?: boolean; children: BlockNode[];
}
export interface Blocking { count: number; maxWaitMs: number; heads: BlockNode[] }
export interface Job { jobId: string; name: string; enabled: boolean; status: 'failed' | 'succeeded' | 'retry' | 'canceled' | 'running' | 'unknown'; lastRun: string | null; durationSec: number | null; message: string | null }
export interface Agent { available: boolean; reason: string | null; state: string | null; jobs: Job[]; failed: number }
export interface Alert { kind: string; id: string; severity: 'warning' | 'critical'; [k: string]: unknown }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; version: string | null; edition: string | null; productVersion: string | null; engineEdition: number | null; uptimeSec: number | null;
  cpu: { sqlPct: number; otherPct: number } | null; memory: { targetMb: number | null; committedMb: number | null; bufferPoolMb: number | null; pct: number | null } | null;
  ple: number | null; batchPerSec: number | null; connections: number | null; sessions: { total: number; active: number } | null;
  blocking: Blocking | null; databases: Database[]; agent: Agent | null; backupThresholdHours: number; alerts: Alert[]; unavailable: { section: string; code: string }[];
}
export interface Sample { ts: string; cpuSql: number | null; cpuOther: number | null; ple: number | null; batchPerSec: number | null; connections: number | null; sessions: number | null; blocked: number | null; bufferPoolMb: number | null; memPct: number | null }
export interface FragIndex { schema: string; table: string; index: string; type: string; fragPct: number; pages: number }
export interface MissingIndex { schema: string; table: string; equalityColumns: string | null; inequalityColumns: string | null; includedColumns: string | null; seeks: number; scans: number; impactPct: number; improvement: number }
export interface UserSession { spid: number; login: string | null; host: string | null; app: string | null; db: string | null; status: string; cpuMs: number | null; reads: number | null; writes: number | null; openTran: number | null; blockedBy: number; waitType: string | null; elapsedMs: number | null; command: string | null; sqlText: string | null }
export interface JobHistory { id: number; stepId: number; stepName: string; status: string; runAt: string | null; durationSec: number | null; message: string | null }
export interface QueryResult { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `sqlserver-manager.metrics`. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [readOnly, setReadOnly] = useState(true);
  const [error, setError] = useState(false);
  const [lastEventAt, setLastEventAt] = useState(0);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const [l, h] = await Promise.all([
        apiFetch<{ snapshot: Snapshot | null; readOnlyMode: boolean }>(`${base(instanceId)}/latest`),
        apiFetch<{ samples: Sample[] }>(`${base(instanceId)}/history?limit=120`),
      ]);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setReadOnly(l.readOnlyMode !== false); setSamples(h.samples); setError(false);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true; setSnapshot(null); setSamples([]); setError(false);
    void load();
    return () => { alive.current = false; };
  }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type !== `${MODULE}.metrics`) return;
    setLastEventAt(Date.now());
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });

  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await load();
  }, [instanceId, load]);

  return { snapshot, samples, readOnly, error, lastEventAt, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Exécute un appel serveur ; expose l'état occupé et le code d'erreur (jamais de message brut). */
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
/** > 10 % : jaune, > 30 % : rouge. */
export const fragClass = (pct: number) => (pct > 30 ? 'text-hud-danger' : pct > 10 ? 'text-hud-warn' : 'text-hud-ok');
/** Fraîcheur d'une sauvegarde : absente → danger ; au-delà du seuil → danger ; > 75 % du seuil → warn. */
export const freshClass = (b: BackupInfo | null | undefined, limitHours: number) => (!b ? 'text-hud-muted' : b.ageHours > limitHours ? 'text-hud-danger' : b.ageHours > limitHours * 0.75 ? 'text-hud-warn' : 'text-hud-ok');

type T = TFunction<'mod:sqlserver-manager'>;
export function fmtMb(v: number | null | undefined, t: T): string {
  if (v === null || v === undefined) return '—';
  if (v >= 1048576) return `${(v / 1048576).toFixed(1)} ${t('unit.tb')}`;
  if (v >= 1024) return `${(v / 1024).toFixed(v >= 10240 ? 0 : 1)} ${t('unit.gb')}`;
  return `${Math.round(v)} ${t('unit.mb')}`;
}
export function fmtUptime(sec: number | null | undefined, t: T): string {
  if (sec === null || sec === undefined || sec <= 0) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} ${t('unit.day')} ${h} ${t('unit.hour')}` : h > 0 ? `${h} ${t('unit.hour')} ${m} ${t('unit.min')}` : `${m} ${t('unit.min')}`;
}
export function fmtAge(hours: number | null | undefined, t: T): string {
  if (hours === null || hours === undefined) return t('backup.never');
  return hours >= 48 ? `${Math.round(hours / 24)} ${t('unit.day')}` : hours >= 1 ? `${Math.round(hours)} ${t('unit.hour')}` : `${Math.max(1, Math.round(hours * 60))} ${t('unit.min')}`;
}
export function fmtMs(ms: number | null | undefined, t: T): string {
  if (ms === null || ms === undefined) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} ${t('unit.sec')}` : `${ms} ${t('unit.ms')}`;
}
export const fmtNum = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString());
export const fmtRate = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(v >= 100 ? 0 : 1));
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

/** Cellule CSV : échappe les guillemets et neutralise l'injection de formules (= + - @ en tête). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
export const toCsv = (cols: string[], rows: Record<string, unknown>[]) => [cols.map(csvCell).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');

export function download(name: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}
