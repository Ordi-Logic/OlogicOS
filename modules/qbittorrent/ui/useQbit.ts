import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'qbittorrent';
export const base = (id: string) => `/api/modules/${MODULE}/instances/${id}`;

export type Connection = 'connected' | 'firewalled' | 'disconnected';
export interface Torrent {
  hash: string; name: string; size: number; progress: number; state: string; dlspeed: number; upspeed: number; eta: number | null; ratio: number;
  category: string; tags: string[]; savePath: string; numSeeds: number; numLeechs: number; numComplete: number; numIncomplete: number;
  addedOn: number | null; completionOn: number | null; downloaded: number; uploaded: number; tracker: string;
}
export interface Counts { total: number; downloading: number; seeding: number; completed: number; paused: number; active: number; errored: number; checking: number }
export interface ServerState {
  dlSpeed: number; upSpeed: number; dlData: number; upData: number; dlLimit: number; upLimit: number; altSpeed: boolean;
  connectionStatus: Connection; dhtNodes: number; freeSpace: number | null; ratio: number | null;
}
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; server: ServerState; counts: Counts; torrents: Torrent[];
  top: { hash: string; name: string; progress: number; dlspeed: number; eta: number | null }[];
  categories: Record<string, string>; tags: string[];
}
export interface Sample { ts: string; dl: number; ul: number }

const THROTTLE_MS = 2000;
const HISTORY_MAX = 120;

/** Dernier snapshot, rechargé (throttle 2 s) à chaque événement `qbittorrent.metrics` de l'instance. */
export function useSnapshot(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const [lastEventAt, setLastEventAt] = useState(0);
  const alive = useRef(true);
  const last = useRef(0);

  const load = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const l = await apiFetch<{ snapshot: Snapshot | null }>(`${base(instanceId)}/latest`);
      if (!alive.current) return;
      setSnapshot(l.snapshot); setError(false);
    } catch { if (alive.current) setError(true); }
  }, [instanceId]);

  useEffect(() => {
    alive.current = true; setSnapshot(null); setError(false);
    void load();
    return () => { alive.current = false; };
  }, [load]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type !== 'qbittorrent.metrics') return;
    setLastEventAt(Date.now());
    if (Date.now() - last.current >= THROTTLE_MS) void load();
  });
  const refresh = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${base(instanceId)}/refresh`, { method: 'POST', json: {} }).catch(() => undefined);
    await load();
  }, [instanceId, load]);
  return { snapshot, setSnapshot, error, lastEventAt, reload: load, refresh, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Historique de débits : chargé une fois, puis prolongé par chaque nouveau snapshot (graphe temps réel). */
export function useHistory(instanceId: string | undefined, snapshot: Snapshot | null) {
  const [samples, setSamples] = useState<Sample[]>([]);
  useEffect(() => {
    setSamples([]);
    if (!instanceId) return undefined;
    let alive = true;
    apiFetch<{ samples: Sample[] }>(`${base(instanceId)}/history?limit=${HISTORY_MAX}`).then((r) => { if (alive) setSamples((cur) => mergeSamples(r.samples, cur)); }).catch(() => undefined);
    return () => { alive = false; };
  }, [instanceId]);
  useEffect(() => {
    if (!snapshot?.server) return;
    setSamples((cur) => mergeSamples(cur, [{ ts: snapshot.ts, dl: snapshot.server.dlSpeed, ul: snapshot.server.upSpeed }]));
  }, [snapshot?.ts, snapshot?.server]);
  return samples;
}
function mergeSamples(a: Sample[], b: Sample[]): Sample[] {
  const byTs = new Map<string, Sample>();
  for (const s of [...a, ...b]) byTs.set(s.ts, { ts: s.ts, dl: s.dl, ul: s.ul });
  return [...byTs.values()].sort((x, y) => x.ts.localeCompare(y.ts)).slice(-HISTORY_MAX);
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
export const errText = (t: TFunction, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

// ── Formatage ───────────────────────────────────────────────────────────────────────────────
const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
export function fmtBytes(n: number | null | undefined, lang: string): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  let v = Math.max(n, 0); let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) { v /= 1024; i += 1; }
  return `${v.toLocaleString(lang, { maximumFractionDigits: i === 0 ? 0 : v < 10 ? 2 : 1 })} ${UNITS[i]}`;
}
export const fmtSpeed = (n: number | null | undefined, lang: string) => (n === null || n === undefined ? '—' : `${fmtBytes(n, lang)}/s`);
/** ETA en secondes → « 1 h 05 », « 12 min », « 40 s » ; `null` = infini (∞). */
export function fmtEta(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '∞';
  if (sec < 60) return `${Math.round(sec)} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`;
  return `${Math.floor(sec / 86400)} d ${Math.floor((sec % 86400) / 3600)} h`;
}
export const fmtPct = (p: number, lang: string) => `${(p * 100).toLocaleString(lang, { maximumFractionDigits: 1 })} %`;
export const fmtDate = (epoch: number | null | undefined, lang: string) => (epoch ? new Date(epoch * 1000).toLocaleString(lang) : '—');

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
export const connClass: Record<Connection, string> = { connected: 'text-hud-ok', firewalled: 'text-hud-warn', disconnected: 'text-hud-danger' };

// ── Filtres (miroir de parse.js côté backend) ───────────────────────────────────────────────
export type Filter = 'all' | 'downloading' | 'completed' | 'paused' | 'active' | 'errored';
export const FILTERS: Filter[] = ['all', 'downloading', 'completed', 'paused', 'active', 'errored'];
const DL = new Set(['downloading', 'metaDL', 'forcedMetaDL', 'stalledDL', 'queuedDL', 'forcedDL', 'allocating', 'checkingDL']);
const UP = new Set(['uploading', 'stalledUP', 'queuedUP', 'forcedUP', 'checkingUP']);
const PAUSED = new Set(['pausedDL', 'pausedUP', 'stoppedDL', 'stoppedUP']);
export const isErrored = (t: Torrent) => t.state === 'error' || t.state === 'missingFiles';
export function matchesFilter(t: Torrent, f: Filter): boolean {
  switch (f) {
    case 'downloading': return DL.has(t.state);
    case 'completed': return t.progress >= 1 || UP.has(t.state) || t.state === 'pausedUP' || t.state === 'stoppedUP';
    case 'paused': return PAUSED.has(t.state);
    case 'active': return t.dlspeed > 0 || t.upspeed > 0;
    case 'errored': return isErrored(t);
    default: return true;
  }
}

export type SortKey = 'name' | 'size' | 'progress' | 'dlspeed' | 'upspeed' | 'ratio' | 'eta';
export interface View { filter: Filter; category: string | null; tag: string | null; search: string; sort: SortKey; dir: 'asc' | 'desc' }
export function applyView(list: Torrent[], v: View): Torrent[] {
  const q = v.search.trim().toLowerCase();
  const out = list.filter((t) => matchesFilter(t, v.filter) && (v.category === null || t.category === v.category) && (v.tag === null || t.tags.includes(v.tag)) && (!q || t.name.toLowerCase().includes(q)));
  const sign = v.dir === 'asc' ? 1 : -1;
  const val = (t: Torrent): number | string => (v.sort === 'eta' ? t.eta ?? Number.POSITIVE_INFINITY : t[v.sort]);
  return out.sort((a, b) => {
    const x = val(a); const y = val(b);
    return (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) === Number(y) ? 0 : Number(x) < Number(y) ? -1 : 1) * sign;
  });
}

/** Lit un fichier en base64 (sans préfixe data:). */
export const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onerror = () => reject(new Error('read'));
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.readAsDataURL(file);
});
