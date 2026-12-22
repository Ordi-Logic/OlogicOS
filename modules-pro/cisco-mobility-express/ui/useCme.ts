import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'cisco-mobility-express';
export const API = `/api/modules/${MODULE}`;
export const base = (id: string) => `${API}/instances/${id}`;

export type Band = '2.4' | '5';
export type ApStatus = 'Registered' | 'Downloading' | 'Disjoined';
export interface Radio { slot: number; band: Band | null; channel: number | null; channelAuto: boolean; txLevel: number | null; txDbm: number | null; txAuto: boolean }
export interface ModelInfo { key: string; label: string; standard: string; mimo: string; mu_mimo: boolean; fra: boolean; dual5: boolean; poe: string; antenna: 'internal' | 'external' }
export interface Ap {
  name: string; model: string | null; modelInfo: ModelInfo | null; ip: string | null; mac: string | null; role: 'Master' | 'Subordinate' | null;
  status: ApStatus; uptimeSec: number | null; clients: number; radios: Radio[];
}
export interface Wlan { id: number; profile: string; ssid: string; enabled: boolean; iface: string | null; vlan: number | null; security: string | null; clients: number }
export interface WifiClient {
  mac: string; ip: string | null; hostname: string | null; ap: string | null; slot: number | null; wlanId: number | null; ssid: string | null; protocol: string | null;
  channel: number | null; band: Band | null; rssi: number | null; snr: number | null; state: string | null; durationSec: number | null; username: string | null;
}
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string;
  controller: { name: string | null; aireosVersion: string | null; ip: string | null; country: string | null; masterAp: string | null; uptimeSec: number | null; cpuPct: number | null; memPct: number | null; apsRegistered: number; apsConfigured: number; clientsTotal: number; wlansTotal: number };
  aps: Ap[]; wlans: Wlan[]; clients: WifiClient[]; clientsByBand: { '2.4': number; '5': number };
  alerts: { kind: string; id?: string; severity: 'warning' | 'critical' }[]; unavailable: { section: string; code: string }[]; configDirty: boolean;
  transports: { snmp: boolean; cli: boolean };
}
export interface Sample { ts: string; apsOnline: number; apsTotal: number; clients: number; clients5: number; clients24: number; cpu: number | null; mem: number | null }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `cisco-mobility-express.metrics` de l'instance. */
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

type T = TFunction<'mod:cisco-mobility-express'>;
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

export function fmtUptime(sec: number | null | undefined, t: T) {
  if (sec === null || sec === undefined) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? t('unit.uptimeD', { d, h }) : h ? t('unit.uptimeH', { h, m }) : m ? t('unit.uptimeM', { m }) : t('unit.uptimeS', { s: sec });
}
export const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v)} %`);

export type Quality = 'excellent' | 'good' | 'fair' | 'poor' | 'unknown';
const RANK: Quality[] = ['poor', 'fair', 'good', 'excellent'];
/** Qualité du signal : le plus mauvais des deux critères disponibles (RSSI en dBm, SNR en dB). */
export function qualityOf(rssi: number | null | undefined, snr: number | null | undefined): Quality {
  const r = rssi === null || rssi === undefined ? null : rssi >= -60 ? 3 : rssi >= -67 ? 2 : rssi >= -75 ? 1 : 0;
  const s = snr === null || snr === undefined ? null : snr >= 35 ? 3 : snr >= 25 ? 2 : snr >= 15 ? 1 : 0;
  const worst = r === null ? s : s === null ? r : Math.min(r, s);
  return worst === null ? 'unknown' : RANK[worst]!;
}
export const qualityLevel = (q: Quality) => (q === 'unknown' ? 0 : RANK.indexOf(q) + 1);
export const qualityText: Record<Quality, string> = { excellent: 'text-hud-ok', good: 'text-hud-ok', fair: 'text-hud-warn', poor: 'text-hud-danger', unknown: 'text-hud-muted' };

export interface Row { id: string; name: string; snapshot: Snapshot | null }
/** Totaux consolidés (vue agrégée du widget). */
export function consolidate(rows: Row[]) {
  const live = rows.map((r) => r.snapshot).filter((s): s is Snapshot => !!s && s.status !== 'down');
  return {
    online: live.length, apsUp: live.reduce((a, s) => a + s.controller.apsRegistered, 0), apsTotal: live.reduce((a, s) => a + s.controller.apsConfigured, 0),
    clients: live.reduce((a, s) => a + s.controller.clientsTotal, 0), c5: live.reduce((a, s) => a + s.clientsByBand['5'], 0), c24: live.reduce((a, s) => a + s.clientsByBand['2.4'], 0),
    alerts: live.reduce((a, s) => a + s.alerts.length, 0),
  };
}

/** Relecture périodique du dernier snapshot de chaque instance (aucun appel au contrôleur). */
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
