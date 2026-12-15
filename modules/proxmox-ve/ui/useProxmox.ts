import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const base = (id: string) => `/api/modules/proxmox-ve/instances/${id}`;

export type GuestType = 'qemu' | 'lxc';
export interface Node {
  name: string; status: 'online' | 'offline' | 'unknown'; cpuPct: number | null; cpus: number | null; memB: number | null; maxMemB: number | null; memPct: number | null; uptimeSec: number | null;
  loadavg: number[]; swap: { pct: number | null } | null; rootfs: { pct: number | null } | null; pveVersion: string | null; services: { name: string; running: boolean }[]; updates?: number | null;
}
export interface Guest {
  id: string; vmid: number; name: string; node: string; type: GuestType; status: 'running' | 'stopped' | 'paused' | 'unknown'; template: boolean; lock: string | null;
  cpuPct: number | null; cpus: number | null; memB: number | null; maxMemB: number | null; memPct: number | null; maxDiskB: number | null; uptimeSec: number | null; tags: string[];
}
export interface Storage { id: string; name: string; node: string | null; type: string | null; content: string[]; status: 'available' | 'unavailable'; shared: boolean; usedB: number | null; totalB: number | null; pct: number | null }
export interface Task { upid: string; node: string; type: string; vmid: number | null; user: string | null; status: string; ok: boolean; running: boolean; startedAt: string | null; endedAt: string | null }
export interface Alert { kind: string; id: string; severity: 'warning' | 'critical'; pct?: number }
export interface Totals { nodesOnline: number; nodesTotal: number; guestsRunning: number; guestsStopped: number; guestsPaused: number; cpuPct: number | null; memPct: number | null }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; version: string | null; cluster: { clustered: boolean; name: string | null; quorate: boolean };
  nodes: Node[]; guests: Guest[]; storages: Storage[]; tasks: Task[]; totals: Totals; alerts: Alert[];
}
export interface Sample { ts: string; totals: Totals }
export interface GuestSnap { name: string; description: string; createdAt: string | null; vmstate: boolean }
export interface GuestConfig { name: string | null; cores: number | null; memory: number | null; swap?: number | null; onboot: boolean; tags: string[]; description: string }

const THROTTLE_MS = 2000;

/** Dernier snapshot + historique ; rechargés (throttle 2 s) à chaque événement `proxmox-ve.metrics` de l'instance. */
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
  useModuleEvents('proxmox-ve', instanceId, (e) => {
    if (e.type !== 'proxmox-ve.metrics') return;
    setLastEventAt(Date.now());
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });

  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST' }).catch(() => undefined);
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
export const put = <T,>(url: string, json: unknown) => apiFetch<T>(url, { method: 'PUT', json });
export const del = <T,>(url: string) => apiFetch<T>(url, { method: 'DELETE' });
export const guestUrl = (id: string, g: Pick<Guest, 'node' | 'type' | 'vmid'>) => `${base(id)}/nodes/${encodeURIComponent(g.node)}/${g.type}/${g.vmid}`;

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const guestText: Record<Guest['status'], string> = { running: 'text-hud-ok', stopped: 'text-hud-muted', paused: 'text-hud-warn', unknown: 'text-hud-muted' };

type T = TFunction<'mod:proxmox-ve'>;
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
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

/** Agrège plusieurs snapshots pour la vue « Tous les serveurs ». */
export function mergeSnapshots(list: { name: string; id: string; snapshot: Snapshot | null }[]) {
  const ok = list.filter((x) => x.snapshot?.nodes);
  return {
    nodes: ok.flatMap((x) => x.snapshot!.nodes.map((n) => ({ ...n, instanceId: x.id, instanceName: x.name }))),
    guests: ok.flatMap((x) => x.snapshot!.guests.map((g) => ({ ...g, instanceId: x.id, instanceName: x.name }))),
    storages: ok.flatMap((x) => x.snapshot!.storages.map((s) => ({ ...s, instanceId: x.id, instanceName: x.name }))),
    tasks: ok.flatMap((x) => x.snapshot!.tasks.map((s) => ({ ...s, instanceId: x.id, instanceName: x.name }))).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, 40),
    alerts: ok.flatMap((x) => x.snapshot!.alerts.map((a) => ({ ...a, instanceName: x.name }))),
  };
}

export type View = ReturnType<typeof mergeSnapshots>;

/** Vue « Tous les serveurs » : relecture périodique du dernier snapshot de chaque instance (aucun appel Proxmox). */
export function useAllSnapshots(instances: { id: string; name: string }[], enabled: boolean) {
  const [items, setItems] = useState<{ id: string; name: string; snapshot: Snapshot | null }[]>([]);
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
