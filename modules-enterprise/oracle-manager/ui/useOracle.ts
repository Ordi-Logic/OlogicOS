import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'oracle-manager';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Tablespace { name: string; kind: string; usedMb: number | null; sizeMb: number | null; usedPct: number | null }
export interface BlockNode {
  sid: number; serial: number | null; blockedBy: number | null; user: string | null; machine: string | null; program: string | null; status: string | null; event: string | null;
  waitSec: number; sqlId: string | null; sql: string | null; blockedCount?: number; maxWaitSec?: number; cycle?: boolean; children: BlockNode[];
}
export interface Blocking { count: number; maxWaitSec: number; heads: BlockNode[] }
export interface Alert { kind: string; id: string; severity: 'warning' | 'critical'; [k: string]: unknown }
export interface Metrics {
  cpuPct: number | null; dbCpuRatio: number | null; activeSessionsAvg: number | null; tps: number | null; execPerSec: number | null;
  physReadsPerSec: number | null; logicalReadsPerSec: number | null; bufferHitPct: number | null; openCursors: number | null;
}
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; version: string | null; instanceName: string | null; hostName: string | null; role: string | null; dbName: string | null;
  openMode: string | null; logMode: string | null; clustered: boolean; uptimeSec: number | null;
  sessions: { total: number; active: number; limit: number | null; pct: number | null } | null; metrics: Metrics | null;
  tablespaces: Tablespace[]; blocking: Blocking | null; alerts: Alert[]; unavailable: { section: string; code: string }[];
}
export interface Sample { ts: string; cpuPct: number | null; aas: number | null; tps: number | null; execPerSec: number | null; sessions: number | null; active: number | null; blocked: number | null; maxTablespacePct: number | null }
export interface UserSession { sid: number; serial: number; user: string | null; status: string; osUser: string | null; machine: string | null; program: string | null; blockedBy: number | null; event: string | null; waitSec: number | null; lastCallSec: number | null; sqlId: string | null; sql: string | null }
export interface TopStatement { sqlId: string; elapsedSec: number | null; cpuSec: number | null; executions: number | null; bufferGets: number | null; diskReads: number | null; schema: string | null; sql: string | null }
export interface QueryResult { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `oracle-manager.metrics`. */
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
/** ≥ 90 % : rouge, ≥ 75 % : jaune. */
export const pctClass = (pct: number | null | undefined) => (pct == null ? 'text-hud-muted' : pct >= 90 ? 'text-hud-danger' : pct >= 75 ? 'text-hud-warn' : 'text-hud-ok');

type T = TFunction<'mod:oracle-manager'>;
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
export const fmtNum = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString());
export const fmtRate = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(v >= 100 ? 0 : 1));
export const fmtSec = (v: number | null | undefined, t: T) => (v === null || v === undefined ? '—' : v >= 60 ? `${Math.round(v / 60)} ${t('unit.min')}` : `${v} ${t('unit.sec')}`);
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
