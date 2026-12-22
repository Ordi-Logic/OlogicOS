import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const base = (id: string) => `/api/modules/opnsense/instances/${id}`;

export type Health = 'ok' | 'loss' | 'latency' | 'down' | 'pending';
export interface Gateway { name: string; address: string | null; health: Health; status: string | null; rttMs: number | null; stddevMs: number | null; lossPct: number | null }
export interface Iface { id: string; descr: string; device: string; status: 'up' | 'down'; ipv4: string[]; ipv6: string[]; rxBps: number | null; txBps: number | null; rxPps: number | null; txPps: number | null; errIn: number; errOut: number; drops: number }
export interface Service { id: string; name: string; description: string; running: boolean; locked: boolean }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string;
  system: { name: string | null; version: string | null; uptimeSec: number | null; loadAvg: number[]; cpuPct: number | null; mem?: { totalB: number; usedB: number; pct: number } | null; disk?: { mount: string; pct: number | null } | null; tempC: number | null; firmware?: { state?: 'unknown' | 'up_to_date' | 'updates' | 'major_only' | 'error'; updates: number; needsReboot: boolean } };
  interfaces: Iface[]; gateways: Gateway[]; services: Service[];
  wan: { id: string; status: string; rxBps: number | null; txBps: number | null } | null;
  capabilities?: Capabilities; proxy?: ProxySummary;
  pf: { states: number | null }; counts: { rules: number | null; leases: number | null; vpn: number | null };
}
export interface Capabilities { haproxy: boolean; nginx: boolean; acme: boolean }
export type SvcState = 'running' | 'stopped' | 'error';
export interface AcmeSummary { total: number; ok: number; expiringSoon: number; failed: number; minDaysLeft: number | null }
export interface ProxySummary { haproxy?: { status: SvcState }; nginx?: { status: SvcState }; acme?: AcmeSummary }
export interface Sample { ts: string; cpu: number | null; memPct: number | null; rxBps: number | null; txBps: number | null }

/** Dernier snapshot + historique ; rechargés à chaque événement `opnsense.metrics` de l'instance. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    if (!instanceId) return;
    try {
      const [l, h] = await Promise.all([
        apiFetch<{ snapshot: Snapshot | null; pendingChanges: boolean }>(`${base(instanceId)}/latest`),
        apiFetch<{ samples: Sample[] }>(`${base(instanceId)}/history?limit=120`),
      ]);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setPending(l.pendingChanges); setSamples(h.samples); setError(false);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true; setSnapshot(null); setSamples([]); setError(false);
    void load();
    return () => { alive.current = false; };
  }, [load]);
  useModuleEvents('opnsense', instanceId, (e) => { if (e.type === 'opnsense.metrics') void load(); });

  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST' }).catch(() => undefined);
    await load();
  }, [instanceId, load]);

  return { snapshot, samples, pending, error, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Lecture live d'une ressource OPNsense (ARP, baux, règles…) ; `reload()` pour relire. */
export function useLive<T>(instanceId: string | undefined, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!instanceId) return;
    let alive = true;
    setLoading(true);
    apiFetch<T>(`${base(instanceId)}${path}`)
      .then((d) => { if (alive) { setData(d); setError(null); } })
      .catch((e: unknown) => { if (alive) { setData(null); setError(e instanceof ApiError ? e.message : 'error'); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [instanceId, path, n]);
  return { data, error, loading, reload: () => setN((x) => x + 1) };
}

/** Exécute une action serveur ; expose l'état occupé et le code d'erreur (jamais de message brut). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]); // « champ: message » (validation) ou sortie de configtest
  const run = useCallback(async <T,>(fn: () => Promise<T>, doneKey?: string): Promise<T | undefined> => {
    setBusy(true); setError(null); setDone(null); setDetails([]);
    try { const r = await fn(); if (doneKey) setDone(doneKey); return r; }
    catch (e) { setError(e instanceof ApiError ? e.message : 'error'); setDetails(e instanceof ApiError ? e.details : []); return undefined; }
    finally { setBusy(false); }
  }, []);
  const reset = useCallback(() => { setError(null); setDone(null); setDetails([]); }, []);
  return { run, busy, error, done, details, reset };
}

export const post = <T,>(url: string, json?: unknown) => apiFetch<T>(url, { method: 'POST', json: json ?? {} });
export const put = <T,>(url: string, json: unknown) => apiFetch<T>(url, { method: 'PUT', json });
export const del = <T,>(url: string) => apiFetch<T>(url, { method: 'DELETE' });

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const healthText: Record<Health, string> = { ok: 'text-hud-ok', loss: 'text-hud-warn', latency: 'text-hud-warn', down: 'text-hud-danger', pending: 'text-hud-muted' };

type T = TFunction<'mod:opnsense'>;
export function fmtBps(v: number | null | undefined, t: T): string {
  if (v === null || v === undefined) return '—';
  const [n, u] = v >= 1e9 ? [v / 1e9, 'gbps'] : v >= 1e6 ? [v / 1e6, 'mbps'] : v >= 1e3 ? [v / 1e3, 'kbps'] : [v, 'bps'];
  return `${n.toFixed(n >= 100 ? 0 : 1)} ${t(`unit.${u}`)}`;
}
export function fmtUptime(sec: number | null | undefined, t: T): string {
  if (sec === null || sec === undefined) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} ${t('unit.day')} ${h} ${t('unit.hour')}` : h > 0 ? `${h} ${t('unit.hour')} ${m} ${t('unit.min')}` : `${m} ${t('unit.min')}`;
}
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
