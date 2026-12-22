import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'mongodb-manager';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export interface Ops { insert: number | null; query: number | null; update: number | null; delete: number | null; command: number | null; getmore: number | null }
export interface Member { name: string; state: string; up: boolean; self: boolean; lagSec: number | null; uptimeSec: number | null; pingMs: number | null }
export interface ReplicaSet { name: string | null; primary: string | null; members: Member[]; maxLagSec: number | null }
export interface Database { name: string; sizeOnDisk: number | null; dataSize: number | null; storageSize: number | null; indexSize: number | null; collections: number | null; objects: number | null; empty: boolean }
export interface LiveOp { opid: number | string; ns: string; op: string; type: string | null; desc: string | null; secs: number; waiting: boolean; planSummary: string | null; client: string | null; command: unknown }
export interface Alert { kind: string; id: string; severity: 'warning' | 'critical'; pct?: number; lagSec?: number }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; version: string | null; process: string | null; uptimeSec: number | null; host: string | null; storageEngine: string | null; role: string | null;
  connections: { current: number | null; available: number | null; pct: number | null } | null;
  mem: { residentMb: number | null; virtualMb: number | null } | null;
  cache: { usedB: number | null; maxB: number | null; pct: number | null; dirtyB: number | null; dirtyPages: number | null } | null;
  ops: Ops; net: { inBps: number | null; outBps: number | null }; replicaSet: ReplicaSet | null; databases: Database[];
  totals: { databases: number; sizeOnDisk: number; dataSize: number; indexSize: number; collections: number; objects: number };
  slowOps: LiveOp[]; alerts: Alert[];
}
export interface Sample { ts: string; ops: Ops; cachePct: number | null; connPct: number | null; connections: number | null }
export interface Collection { name: string; type: string; count: number | null; sizeB: number | null; storageB: number | null; indexB: number | null; indexes: number | null }
export interface IndexInfo { name: string; key: Record<string, number | string>; unique: boolean; sparse: boolean; ttl: number | null; partial: boolean; sizeB: number | null }
export interface PlanSummary { stage: string | null; collScan: boolean; usesIndex: boolean; stages: string[]; indexName: string | null; nReturned: number | null; totalDocsExamined: number | null; totalKeysExamined: number | null; executionTimeMillis: number | null }

const THROTTLE_MS = 2000;
export const OP_KEYS = ['insert', 'query', 'update', 'delete'] as const;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `mongodb-manager.metrics`. */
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
export const del = <T,>(url: string) => apiFetch<T>(url, { method: 'DELETE' });
export const enc = encodeURIComponent;

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const totalOps = (o: Ops | undefined | null) => (o ? OP_KEYS.reduce((a, k) => a + (o[k] ?? 0), 0) : null);

type T = TFunction<'mod:mongodb-manager'>;
export function fmtBytes(v: number | null | undefined, t: T): string {
  if (v === null || v === undefined) return '—';
  const u = ['b', 'kb', 'mb', 'gb', 'tb', 'pb'];
  let n = v; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i += 1; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${t(`unit.${u[i]}`)}`;
}
export function fmtUptime(sec: number | null | undefined, t: T): string {
  if (sec === null || sec === undefined || sec <= 0) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} ${t('unit.day')} ${h} ${t('unit.hour')}` : h > 0 ? `${h} ${t('unit.hour')} ${m} ${t('unit.min')}` : `${m} ${t('unit.min')}`;
}
export const fmtNum = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString());
export const fmtRate = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(v >= 100 ? 0 : 1));
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
