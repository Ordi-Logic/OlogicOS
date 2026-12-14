import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'network-devices';
export const API = `/api/modules/${MODULE}`;
export const base = (id: string) => `${API}/instances/${id}`;

export type DeviceType = 'switch' | 'l3-switch' | 'router';
export type OsFamily = 'cisco-ios' | 'cisco-sxb-cli' | 'omada-cli' | 'snmp-generic';
export type PortState = 'up' | 'down' | 'disabled' | 'unknown';
export type PortRole = 'access' | 'uplink' | 'wan-routed' | 'combo';
export type Media = 'rj45' | 'sfp' | 'sfp+' | 'combo';

export interface Capabilities {
  supportsSshCli: boolean; supportsTelnet: boolean; supportsSnmp: boolean; supportsPoe: boolean; poeBudgetWatts: number; supportsVlanConfig: boolean;
  supportsSaveConfig: boolean; supportsRoutingTable: boolean; supportsTunnels: boolean; supportsNat: boolean;
}
export interface PortGroup { id: string; label: string; role: PortRole; media: Media; rows?: 1 | 2; ports: { prefix?: string; from?: number; to?: number; suffix?: string; list?: string[]; poe: boolean } }
export interface Model {
  modelId: string; builtin: boolean; vendor: string; modelName: string; deviceType: DeviceType; osFamily: OsFamily;
  capabilities: Capabilities; layout: { groups: PortGroup[] }; snmp: { oids: Record<string, string> }; commands: Record<string, string>;
}
export interface Port {
  name: string; group: string; role: PortRole; media: Media; row: 1 | 2; index: number; l2: boolean; state: PortState; speedMbps: number | null; vlan: number | null;
  alias: string | null; rxBps: number | null; txBps: number | null; poe: { supported: boolean; admin?: string | null; oper?: string | null; watts?: number | null };
}
export interface L3Interface { name: string; ip: string | null; up: boolean; status: string; ipv6: string[] }
export interface Tunnel { name: string; up: boolean; mode: string | null; source: string | null; destination: string | null }
export interface Route { family: 4 | 6; code: string; prefix: string; distance: number | null; metric: number | null; nextHop: string | null; iface: string | null; connected: boolean }
export interface Alert { kind: 'wan' | 'tunnel' | 'poe-budget' | 'poe-port' | 'dhcp-pool'; id?: string; severity: 'warning' | 'critical' }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string;
  identity: { modelId: string; modelName: string; vendor: string; deviceType: DeviceType; osFamily: OsFamily; sysName: string | null; sysDescr: string | null };
  uptimeSec: number | null; cpuPct: number | null; memPct: number | null; tempC: number | null;
  ports: Port[]; totals: { portsTotal: number; portsUp: number; rxBps: number; txBps: number };
  poe: { budgetWatts: number | null; usedWatts: number | null } | null;
  routing: { interfaces: L3Interface[]; tunnels: Tunnel[]; routes: Route[]; nat: { active: number | null; hits: number | null; misses: number | null } | null; at: string } | null;
  wan: { name: string; up: boolean }[]; vlanCount: number | null; macCount: number | null; alerts: Alert[]; unavailable: { section: string; code: string; stage?: string }[];
  transports: { snmp: boolean; cli: boolean };
  capabilities?: Detected; neighbors?: { count: number; lldp: number; cdp: number } | null; dhcp?: { pools: { name: string; total: number | null; allocated: number; usagePct: number | null }[]; total: number; allocated: number; bindings: number; conflicts: number } | null;
}
export interface Detected { dhcpServer: boolean; arpTable: boolean; macTable: boolean; dhcpReservations: boolean; lldp?: boolean; cdp?: boolean }
export type NeighborType = 'switch' | 'router' | 'ap' | 'phone' | 'server' | 'unknown';
/** Voisin LLDP / CDP fusionné (un enregistrement par voisin et par port local). */
export interface Neighbor {
  localPort: string; remoteDeviceName: string | null; remotePort: string | null; remoteIp: string | null; remoteChassisId: string | null; platform: string | null;
  systemDescription: string | null; deviceType: NeighborType; protocols: ('LLDP' | 'CDP')[]; vlanId: number | null; nativeVlan: number | null; powerDrawnWatts: number | null;
}
export interface UplinkPort { port: string; neighbor: string | null; remotePort: string | null; deviceType: NeighborType; protocols: string[] }
export interface DhcpPool { name: string; network: string | null; cidr: string | null; vlan: number | null; defaultRouter: string | null; dns: string[]; leaseSec: number | null; rangeLow: string | null; rangeHigh: string | null; total: number | null; allocated: number; usagePct: number | null }
export interface DhcpBinding { ip: string; mac: string | null; hostname: string | null; type: 'automatic' | 'manual'; expires: string | null; infinite: boolean; pool: string | null; reservedOnly?: boolean }
export interface Endpoint { mac: string; ip: string | null; hostname: string | null; vendor: string | null; port: string | null; vlan: number | null; speedMbps: number | null; poeW: number | null; dhcp: { type: 'automatic' | 'manual'; pool: string | null } | null }
export interface Sample { ts: string; portsUp: number; rxBps: number; txBps: number; poeWatts: number | null; cpu: number | null; mem: number | null; tempC: number | null }
export interface Vlan { id: number; name: string; status: string; ports: string[]; tagged?: string[] }
export interface MacEntry { mac: string; vlan: number | null; port: string; type: string }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `network-devices.metrics` de l'instance. */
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

/** Baux / pools DHCP (rien n'est interrogé si le serveur DHCP n'est pas détecté sur l'équipement). */
export function useDhcp(instanceId: string, enabled = true) {
  const [data, setData] = useState<{ pools: DhcpPool[]; bindings: DhcpBinding[]; conflicts: { ip: string; method: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (refresh = false) => {
    if (!enabled) return;
    try { const r = await apiFetch<Partial<NonNullable<typeof data>>>(`${base(instanceId)}/dhcp${refresh ? '?refresh=true' : ''}`); setData({ pools: r.pools ?? [], bindings: r.bindings ?? [], conflicts: r.conflicts ?? [] }); setError(null); } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); }
  }, [instanceId, enabled]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, reload: load };
}
/** Hôtes résolus Port ↔ MAC ↔ IP ↔ Hostname ↔ constructeur. */
export function useEndpoints(instanceId: string, enabled = true) {
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  useEffect(() => {
    let alive = true;
    if (enabled) apiFetch<{ endpoints: Endpoint[] }>(`${base(instanceId)}/endpoints`).then((r) => { if (alive) setEndpoints(r.endpoints); }).catch(() => undefined);
    return () => { alive = false; };
  }, [instanceId, enabled]);
  return endpoints;
}
/** Voisins LLDP / CDP et ports d'uplink (inventaire persisté côté serveur). */
export function useNeighbors(instanceId: string, enabled = true) {
  const [data, setData] = useState<{ neighbors: Neighbor[]; uplinkPorts: UplinkPort[] }>({ neighbors: [], uplinkPorts: [] });
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    if (enabled) apiFetch<{ neighbors: Neighbor[]; uplinkPorts: UplinkPort[] }>(`${base(instanceId)}/neighbors`).then((r) => { if (alive) { setData({ neighbors: r.neighbors ?? [], uplinkPorts: r.uplinkPorts ?? [] }); setError(false); } }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [instanceId, enabled]);
  return { ...data, error };
}
export function fmtRemaining(b: { expires: string | null; infinite: boolean }, t: T) {
  if (b.infinite) return t('dhcp.infinite');
  if (!b.expires) return '—';
  const sec = Math.round((new Date(b.expires).getTime() - Date.now()) / 1000);
  if (sec <= 0) return t('dhcp.expired');
  return sec >= 86400 ? t('unit.uptimeD', { d: Math.floor(sec / 86400), h: Math.floor((sec % 86400) / 3600) }) : sec >= 3600 ? t('unit.uptimeH', { h: Math.floor(sec / 3600), m: Math.floor((sec % 3600) / 60) }) : t('unit.uptimeM', { m: Math.max(1, Math.floor(sec / 60)) });
}

/** Profil matériel (liste complète ou un seul). */
export function useModels() {
  const [models, setModels] = useState<Model[]>([]);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    try { setModels((await apiFetch<{ models: Model[] }>(`${API}/models`)).models); setError(false); } catch { setError(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return { models, error, reload: load };
}
export function useModel(modelId: string | undefined) {
  const [model, setModel] = useState<Model | null>(null);
  useEffect(() => {
    let alive = true; setModel(null);
    if (modelId) apiFetch<Model>(`${API}/models/${modelId}`).then((m) => { if (alive) setModel(m); }).catch(() => undefined);
    return () => { alive = false; };
  }, [modelId]);
  return model;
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

type T = TFunction<'mod:network-devices'>;
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');
export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const isL3 = (s: { deviceType?: DeviceType } | undefined) => s?.deviceType === 'router' || s?.deviceType === 'l3-switch';

export const fmtBps = (v: number | null | undefined) => {
  if (v === null || v === undefined) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)} Gbit/s`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)} Mbit/s`;
  if (v >= 1e3) return `${Math.round(v / 1e3)} kbit/s`;
  return `${v} bit/s`;
};
export const fmtSpeed = (m: number | null | undefined) => (m ? (m >= 1000 ? `${m / 1000} Gbit/s` : `${m} Mbit/s`) : '—');
export const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v)} %`);
export const fmtW = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v.toFixed(v % 1 ? 1 : 0)} W`);
export const fmtC = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v} °C`);
export function fmtUptime(sec: number | null | undefined, t: T) {
  if (sec === null || sec === undefined) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? t('unit.uptimeD', { d, h }) : h ? t('unit.uptimeH', { h, m }) : t('unit.uptimeM', { m });
}

export interface Row { id: string; name: string; snapshot: Snapshot | null }
/** Totaux consolidés (vue agrégée du widget). */
export function consolidate(rows: Row[]) {
  const live = rows.map((r) => r.snapshot).filter((s): s is Snapshot => !!s && s.status !== 'down');
  const poe = live.filter((s) => s.poe);
  return {
    online: live.length, portsUp: live.reduce((a, s) => a + s.totals.portsUp, 0), portsTotal: live.reduce((a, s) => a + s.totals.portsTotal, 0),
    poeUsed: poe.length ? poe.reduce((a, s) => a + (s.poe?.usedWatts ?? 0), 0) : null, poeBudget: poe.length ? poe.reduce((a, s) => a + (s.poe?.budgetWatts ?? 0), 0) : null,
  };
}

/** Relecture périodique du dernier snapshot de chaque instance (aucun appel équipement). */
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
