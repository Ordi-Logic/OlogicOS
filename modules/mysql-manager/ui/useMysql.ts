import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'mysql-manager';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;
export const enc = encodeURIComponent;

export interface Connections { connected: number | null; max: number | null; usedPct: number | null; running: number | null; abortedConnects: number | null; abortedClients: number | null; maxUsed: number | null }
export interface Perf { qps: number | null; slowQueries: number | null; slowPerSec: number | null; questions: number | null; bytesInPerSec: number | null; bytesOutPerSec: number | null; bytesReceived: number | null; bytesSent: number | null }
export interface Innodb { bufferPoolBytes: number | null; pagesTotal: number | null; pagesFree: number | null; hitPct: number | null; hitRecentPct: number | null }
export interface Processes { total: number; active: number; longRunning: number }
export interface BlockNode {
  id: number; blockedBy: number | null; blockedByAll: number[]; waitMs: number; xactSec: number | null; rowsLocked: number | null; rowsModified: number | null; user: string | null; host: string | null;
  db: string | null; state: string | null; sql: string | null; blockedCount: number; maxWaitMs: number; cycle?: boolean; children: BlockNode[];
}
export interface Blocking { count: number; maxWaitMs: number; heads: BlockNode[]; waitingOrphans: BlockNode[] }
export interface Database { name: string; charset: string | null; tables: number; dataBytes: number; indexBytes: number; freeBytes: number; sizeBytes: number; fragPct: number; engines: string[] }
export interface TableRow { database: string; table: string; engine: string | null; rows: number | null; dataBytes: number; indexBytes: number; freeBytes: number; fragPct: number }
export interface Maintenance { at?: string; topSize: TableRow[]; topFragmented: TableRow[]; errors?: { section: string; code: string }[] }
export interface Replication { source: string | null; io: boolean | null; sql: boolean | null; lagSec: number | null; lastError: string | null }
export interface Galera { size: number | null; state: string | null; ready: boolean; clusterStatus: string | null }
export interface Alert { kind: string; id: string; severity: 'warning' | 'critical'; [k: string]: unknown }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; flavor: 'mysql' | 'mariadb' | null; engineLabel: string | null; version: string | null; versionNumber: string | null; major: number | null;
  hostname: string | null; readOnly: boolean | null; uptimeSec: number | null; connections: Connections | null; perf: Perf; innodb: Innodb | null; processes: Processes | null; blocking: Blocking | null;
  databases: Database[] | null; totals: { sizeBytes: number | null; dataBytes: number | null; indexBytes: number | null; freeBytes: number | null; qps: number | null; hitPct: number | null };
  maintenance: Maintenance | null; replication: Replication | null; galera: Galera | null; alerts: Alert[]; unavailable: { section: string; code: string }[];
}
export interface Sample { ts: string; connections: number | null; running: number | null; qps: number | null; hitPct: number | null; blocked: number | null; sizeBytes: number | null }
export interface UserSession { id: number; user: string | null; host: string | null; db: string | null; command: string; time: number; state: string | null; system: boolean; active: boolean; long: boolean; sql: string | null }
export interface TableItem { name: string; kind: 'table' | 'view'; engine: string | null; rows: number | null; dataBytes: number; indexBytes: number; freeBytes: number }
export interface DbObjects { database: string; charset: string | null; tables: TableItem[]; views: TableItem[]; routines: { name: string; type: string }[] }
export interface TableDetail {
  database: string; table: string; kind: string; engine: string | null; rows: number | null; dataBytes: number; indexBytes: number; freeBytes: number;
  columns: { name: string; type: string; nullable: boolean; default: string | null; key: string | null; extra: string | null }[];
  indexes: { name: string; unique: boolean; primary: boolean; type: string; columns: string[] }[];
  foreignKeys: { name: string; columns: string[]; refDatabase: string; refTable: string; refColumns: string[]; onUpdate: string | null; onDelete: string | null }[];
}
export interface QueryResult { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number; hash?: string; page?: number; pageSize?: number; hasMore?: boolean; affectedRows?: number }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `mysql-manager.metrics`. */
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
/** InnoDB Buffer Pool Hit Ratio : < 90 % danger, < 95 % avertissement léger. */
export const hitClass = (pct: number | null | undefined, warn = 90) => (pct === null || pct === undefined ? 'text-hud-muted' : pct < warn ? 'text-hud-danger' : pct < 95 ? 'text-hud-warn' : 'text-hud-ok');
/** Jauge de connexions : > 80 % warn, ≥ 95 % danger. */
export const connClass = (pct: number | null | undefined) => (pct === null || pct === undefined ? 'text-hud-muted' : pct >= 95 ? 'text-hud-danger' : pct > 80 ? 'text-hud-warn' : 'text-hud-ok');
export const fragClass = (pct: number) => (pct >= 50 ? 'text-hud-danger' : pct >= 20 ? 'text-hud-warn' : '');

type T = TFunction<'mod:mysql-manager'>;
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
export const fmtSec = (s: number | null | undefined, t: T) => (s === null || s === undefined ? '—' : fmtMs(s * 1000, t));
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
