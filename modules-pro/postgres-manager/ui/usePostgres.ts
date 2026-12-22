import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'postgres-manager';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;
export const enc = encodeURIComponent;

export interface Connections { total: number; active: number; idle: number; idleInTx: number; waiting: number; longRunning: number; idleInTxLong: number; max: number | null; usedPct: number | null }
export interface BlockNode {
  pid: number; blockedBy: number | null; blockedByAll: number[]; waitType: string | null; lockWanted: string | null; waitMs: number; xactMs: number | null; db: string | null; user: string | null;
  host: string | null; app: string | null; state: string | null; sql: string | null; blockedCount: number; maxWaitMs: number; cycle?: boolean; children: BlockNode[];
}
export interface Blocking { count: number; maxWaitMs: number; heads: BlockNode[] }
export interface Extension { name: string; version: string }
export interface Database {
  name: string; sizeBytes: number | null; connections: number; commits: number; rollbacks: number; deadlocks: number; tempFiles: number; tempBytes: number;
  cacheHitPct: number | null; cacheHitRecentPct: number | null; extensions: Extension[] | null;
}
export interface Replica { name: string; addr: string | null; state: string | null; syncState: string | null; lagBytes: number | null; replayLagMs: number | null }
export interface Replication { role: 'primary' | 'standby'; replicas: Replica[]; receiverStatus?: string | null; lagBytes?: number | null; replayDelayMs?: number | null }
export interface TableRow {
  database: string; schema: string; table: string; live: number; dead: number; bloatPct: number; totalBytes: number | null; tableBytes: number | null;
  lastVacuum: string | null; lastAutovacuum: string | null; lastAnalyze: string | null; lastAutoanalyze: string | null;
}
export interface UnusedIndex { database: string; schema: string; table: string; index: string; bytes: number | null }
export interface Maintenance { at?: string; topDead: TableRow[]; topSize: TableRow[]; unusedIndexes: UnusedIndex[]; errors?: { database: string; code: string }[] }
export interface Alert { kind: string; id: string; severity: 'warning' | 'critical'; [k: string]: unknown }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; version: string | null; major: number | null; versionNum: number | null; database: string | null; uptimeSec: number | null; role: 'primary' | 'standby' | null;
  connections: Connections | null; blocking: Blocking | null; databases: Database[]; totals: { sizeBytes: number; cacheHitPct: number | null; txPerSec: number | null };
  replication: Replication | null; maintenance: Maintenance | null; alerts: Alert[]; unavailable: { section: string; code: string }[];
}
export interface Sample { ts: string; connections: number | null; active: number | null; idleInTx: number | null; waiting: number | null; blocked: number | null; txPerSec: number | null; cacheHitPct: number | null; sizeBytes: number | null }
export interface UserSession {
  pid: number; user: string | null; db: string | null; app: string | null; host: string | null; state: string | null; waitType: string | null; waitEvent: string | null;
  queryMs: number | null; stateMs: number | null; xactMs: number | null; blockedBy: number[]; restricted: boolean; sql: string | null;
}
export interface Relation { name: string; kind: 'table' | 'view' | 'matview' | 'foreign'; estRows: number | null; totalBytes: number | null; tableBytes: number | null; indexBytes: number | null }
export interface SchemaObjects { relations: Relation[]; indexes: { name: string; table: string; def: string }[]; functions: { name: string; args: string; lang: string; kind: string }[] }
export interface TableDetail {
  schema: string; name: string; kind: string; totalBytes: number | null; tableBytes: number | null; indexBytes: number | null; estRows: number | null;
  columns: { pos: number; name: string; type: string; nullable: boolean; default: string | null; primary: boolean }[];
  constraints: { name: string; type: string; def: string }[]; indexes: { name: string; def: string; bytes: number | null; unique: boolean; primary: boolean }[];
}
export interface QueryResult { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number; hash?: string; page?: number; pageSize?: number }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `postgres-manager.metrics`. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [allowWrite, setAllowWrite] = useState(false);
  const [error, setError] = useState(false);
  const [lastEventAt, setLastEventAt] = useState(0);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const [l, h] = await Promise.all([
        apiFetch<{ snapshot: Snapshot | null; allowWriteQueries: boolean }>(`${base(instanceId)}/latest`),
        apiFetch<{ samples: Sample[] }>(`${base(instanceId)}/history?limit=120`),
      ]);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setAllowWrite(l.allowWriteQueries === true); setSamples(h.samples); setError(false);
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

  return { snapshot, samples, allowWrite, error, lastEventAt, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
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
/** Cache Hit Ratio : < 90 % danger-warn, < 95 % avertissement léger. */
export const cacheClass = (pct: number | null | undefined, warn = 90) => (pct === null || pct === undefined ? 'text-hud-muted' : pct < warn ? 'text-hud-danger' : pct < 95 ? 'text-hud-warn' : 'text-hud-ok');
/** Jauge de connexions : > 80 % warn, ≥ 95 % danger. */
export const connClass = (pct: number | null | undefined) => (pct === null || pct === undefined ? 'text-hud-muted' : pct >= 95 ? 'text-hud-danger' : pct > 80 ? 'text-hud-warn' : 'text-hud-ok');

type T = TFunction<'mod:postgres-manager'>;
export function fmtBytes(v: number | null | undefined, t: T): string {
  if (v === null || v === undefined) return '—';
  const units = ['b', 'kb', 'mb', 'gb', 'tb'];
  let n = v; let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i === 0 ? Math.round(n) : n.toFixed(n >= 100 ? 0 : 1)} ${t(`unit.${units[i]}`)}`;
}
export function fmtUptime(sec: number | null | undefined, t: T): string {
  if (sec === null || sec === undefined || sec <= 0) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} ${t('unit.day')} ${h} ${t('unit.hour')}` : h > 0 ? `${h} ${t('unit.hour')} ${m} ${t('unit.min')}` : `${m} ${t('unit.min')}`;
}
export function fmtMs(ms: number | null | undefined, t: T): string {
  if (ms === null || ms === undefined) return '—';
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)} ${t('unit.hour')}`;
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)} ${t('unit.min')}`;
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} ${t('unit.sec')}` : `${Math.round(ms)} ${t('unit.ms')}`;
}
export const fmtNum = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString());
export const fmtRate = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(v >= 100 ? 0 : 1));
export const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v.toFixed(1)} %`);
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
export const dateText = (iso: string | null, lang: string) => (iso ? new Date(iso).toLocaleString(lang) : '—');

/** Cellule d'export / d'affichage. */
export const cell = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Cellule CSV : échappe les guillemets et neutralise l'injection de formules (= + - @ en tête). */
export function csvCell(v: unknown): string {
  let s = cell(v);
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
