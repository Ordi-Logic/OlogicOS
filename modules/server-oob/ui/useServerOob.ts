import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'server-oob';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export type Health = 'OK' | 'Warning' | 'Critical' | null;
export type Severity = 'info' | 'warning' | 'critical';
export interface Temp { name: string; kind: 'inlet' | 'exhaust' | 'cpu' | 'other'; celsius: number; critical: number | null; health: Health }
export interface Fan { name: string; rpm: number | null; pct: number | null; health: Health; state: string | null }
export interface Psu { name: string; state: string | null; health: Health; inputVolts: number | null; outputWatts: number | null; capacityW: number | null }
export interface Drive { name: string; controller: string; model: string | null; capacityGB: number | null; media: string | null; health: Health; state: string | null; predictedFailure: boolean }
export interface Controller { name: string; model: string | null; health: Health; state: string | null }
export interface Dimm { name: string; capacityMiB: number | null; speedMhz: number | null; health: Health; state: string | null; eccCorrectable: number | null; eccUncorrectable: number | null }
export interface SelEntry { id: string; created: string | null; severity: Severity; message: string; sensor: string | null }
export interface FanControl { mode: 'auto' | 'manual'; percent: number | null; latched: boolean; pending: boolean; supported: boolean; enabled: boolean; thresholdC: number }
export interface Alert { kind: string; id?: string; severity: 'warning' | 'critical'; celsius?: number }
export interface Totals { watts: number | null; inletC: number | null; exhaustC: number | null; maxCpuC: number | null; maxTempC: number | null; avgRpm: number | null }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string;
  identity: { model: string | null; serviceTag: string | null; serial: string | null; biosVersion: string | null; bmcFirmware: string | null; vendor: string };
  powerState: 'On' | 'Off' | string | null; health: Health; ledOn: boolean | null;
  temps: Temp[]; fans: Fan[]; power: { watts: number | null; psus: Psu[]; volts: { name: string; volts: number }[] };
  storage: { controllers: Controller[]; drives: Drive[] }; memory: Dimm[]; sel: SelEntry[] | null;
  totals: Totals; fanControl: FanControl; alerts: Alert[]; unavailable: { section: string; code: string }[];
}
export interface Sample { ts: string; watts: number | null; inlet: number | null; exhaust: number | null; maxCpu: number | null; avgRpm: number | null; health: Health; power: string | null }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `server-oob.metrics` de l'instance. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [error, setError] = useState(false);
  const [lastEventAt, setLastEventAt] = useState(0);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const [l, h] = await Promise.all([
        apiFetch<{ snapshot: Snapshot | null }>(`${base(instanceId)}/latest`),
        apiFetch<{ samples: Sample[] }>(`${base(instanceId)}/history?limit=120`),
      ]);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setSamples(h.samples); setError(false);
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

  return { snapshot, samples, error, lastEventAt, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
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

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const healthText = (h: Health): string => (h === 'OK' ? 'text-hud-ok' : h === 'Warning' ? 'text-hud-warn' : h === 'Critical' ? 'text-hud-danger' : 'text-hud-muted');
export const powerText = (p: string | null | undefined): string => (p === 'On' ? 'text-hud-ok' : p === 'Off' ? 'text-hud-muted' : 'text-hud-warn');
export const sevText: Record<Severity, string> = { info: 'text-hud-muted', warning: 'text-hud-warn', critical: 'text-hud-danger' };

type T = TFunction<'mod:server-oob'>;
export const fmtNum = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? '—' : v.toFixed(digits));
export const fmtC = (v: number | null | undefined, t: T) => (v === null || v === undefined ? '—' : `${v.toFixed(v % 1 ? 1 : 0)} ${t('unit.celsius')}`);
export const fmtW = (v: number | null | undefined, t: T) => (v === null || v === undefined ? '—' : `${Math.round(v)} ${t('unit.watt')}`);
export const fmtRpm = (v: number | null | undefined, t: T) => (v === null || v === undefined ? '—' : `${Math.round(v)} ${t('unit.rpm')}`);
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

export interface Row { id: string; name: string; snapshot: Snapshot | null }

/** Totaux consolidés de plusieurs serveurs (vue agrégée du widget). */
export function consolidate(rows: Row[]) {
  const snaps = rows.map((r) => r.snapshot).filter((s): s is Snapshot => !!s && s.status !== 'down');
  const num = (xs: (number | null | undefined)[]) => xs.filter((x): x is number => typeof x === 'number');
  const watts = num(snaps.map((s) => s.totals.watts)); const temps = num(snaps.map((s) => s.totals.maxTempC)); const rpm = num(snaps.map((s) => s.totals.avgRpm));
  return {
    watts: watts.length ? watts.reduce((a, b) => a + b, 0) : null,
    avgTempC: temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null,
    maxTempC: temps.length ? Math.max(...temps) : null,
    avgRpm: rpm.length ? rpm.reduce((a, b) => a + b, 0) / rpm.length : null,
  };
}

/** Relecture périodique du dernier snapshot de chaque instance (aucun appel BMC). */
export function useAllSnapshots(instances: { id: string; name: string }[], enabled = true) {
  const [items, setItems] = useState<Row[]>([]);
  const key = instances.map((i) => i.id).join(',');
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      const r = await Promise.all(instances.map(async (i) => {
        try { return { id: i.id, name: i.name, snapshot: (await apiFetch<{ snapshot: Snapshot | null }>(`${base(i.id)}/latest`)).snapshot }; }
        catch { return { id: i.id, name: i.name, snapshot: null }; }
      }));
      if (alive) setItems(r);
    };
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => { alive = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return items;
}
