import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'linux-host-monitor';
export const API = `/api/modules/${MODULE}`;
export const base = (id: string) => `${API}/instances/${id}`;

export interface Disk { mount: string; device: string; type: string | null; size: number; used: number; avail: number; pct: number }
export interface NetIf { name: string; rxBytes: number; txBytes: number; rxBps: number | null; txBps: number | null; addrs: string[] }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; hostname: string | null;
  os: { id: string; prettyName: string; version: string | null }; kernel: string | null; arch: string | null; uptimeSec: number | null; rebootRequired: boolean;
  cpu: { model: string | null; cores: number | null; usagePct: number | null; user: number | null; system: number | null; iowait: number | null; idle: number | null; load: number[] | null };
  mem: { total: number; used: number; available: number; buffers: number; cached: number; usedPct: number | null; swap: { total: number; used: number; usedPct: number | null } };
  disks: Disk[]; io: { dev: string; readBps: number | null; writeBps: number | null }[]; temps: { label: string; c: number }[];
  net: NetIf[]; failedServices: { unit: string; description: string | null }[]; systemState: string | null;
}
export interface Pkg { name: string; current: string | null; candidate: string; arch: string | null; repo: string | null; security: boolean; kernel: boolean }
export interface Updates { manager: string | null; checkedAt?: string; securityKnown: boolean; total: number; security: number | null; kernel: number; stale?: boolean; error?: string; refreshError?: string | null; localDbOnly?: boolean; packages?: Pkg[] }
export interface Sample { ts: string; cpu: number | null; mem: number | null; swap: number | null; disk: number | null; load1: number | null }
export interface Svc { unit: string; load: string; active: string; sub: string; description: string | null }
export interface Proc { pid: number; user: string; cpu: number; mem: number; elapsed: string; command: string }

const THROTTLE_MS = 2000;

/** Dernier snapshot + résumé des mises à jour ; rechargés à chaque événement `metrics` / `updates-checked` / `update-finished`. */
export function useHost(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [updates, setUpdates] = useState<Updates | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const [l, h] = await Promise.all([
        apiFetch<{ snapshot: Snapshot | null; updates: Updates | null }>(`${base(instanceId)}/latest`),
        apiFetch<{ samples: Sample[] }>(`${base(instanceId)}/history?limit=120`),
      ]);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setUpdates(l.updates); setSamples(h.samples); setError(false);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true; setSnapshot(null); setUpdates(null); setSamples([]); setError(false);
    void load();
    return () => { alive.current = false; };
  }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (![`${MODULE}.metrics`, `${MODULE}.updates-checked`, `${MODULE}.update-finished`].includes(e.type)) return;
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });
  return { snapshot, updates, samples, error, reload: load, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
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

type T = TFunction<'mod:linux-host-monitor'>;
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

export function fmtUptime(sec: number | null | undefined, t: T) {
  if (sec === null || sec === undefined) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? t('unit.uptimeD', { d, h }) : h ? t('unit.uptimeH', { h, m }) : t('unit.uptimeM', { m });
}
export const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v)} %`);
export function fmtBytes(n: number | null | undefined) {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let v = n; let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
export const fmtRate = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${fmtBytes(n)}/s`);

export type UpdateTone = 'ok' | 'warn' | 'danger' | 'muted';
/** Badge de mises à jour : couleur selon la gravité (sécurité = danger, standard = warn, aucune = ok). */
export function updateTone(u: Updates | null): UpdateTone {
  if (!u || u.manager === null) return 'muted';
  if ((u.security ?? 0) > 0) return 'danger';
  return u.total > 0 ? 'warn' : 'ok';
}
export const toneText: Record<UpdateTone, string> = { ok: 'text-hud-ok', warn: 'text-hud-warn', danger: 'text-hud-danger', muted: 'text-hud-muted' };
export const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\r/g;
