import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export const MODULE = 'windows';
export const API = `/api/modules/${MODULE}`;
export const base = (id: string) => `${API}/instances/${id}`;

export interface Drive { drive: string; label: string | null; sizeGb: number; freeGb: number; usedPct: number; freePct: number }
export interface EventEntry { time: string | null; log: string | null; provider: string | null; id: number | null; level: number | null; recordId: number | null; message: string | null }
export interface Proc { name: string | null; pid: number | null; cpuPct: number; memoryMb: number }
export interface Snapshot {
  ts: string; status: InstanceStatus; error?: string; transport: 'winrm' | 'ssh';
  hostname: string | null; domain: string | null;
  os: { name: string | null; version: string | null; build: string | null; arch: string | null };
  uptimeSec: number | null; rebootPending: boolean;
  cpu: { usagePct: number | null; logical: number | null };
  memory: { totalMb: number; freeMb: number; usedPct: number | null };
  disks: Drive[]; alertServices?: string[]; events: EventEntry[]; processes: Proc[];
}
export interface Sample { ts: string; cpu: number | null; memory: number | null }
export interface Svc { name: string; displayName: string | null; state: string | null; startMode: string | null; account: string | null; monitored: boolean }

export interface PendingUpdate { title: string; kb: string[]; severity: string; sizeMb: number | null; downloaded: boolean; rebootRequired: boolean }
export interface InstallResult { installed: number; resultCode: number; rebootRequired: boolean }
export interface UpdatesState {
  checkedAt: string | null; updates: PendingUpdate[]; error: string | null; stale: boolean;
  lastInstall: (Partial<InstallResult> & { at: string; error: string | null }) | null;
  running: { kind: 'scan' | 'install' | 'reboot'; startedAt: string } | null;
}

const THROTTLE_MS = 2000;
const UPDATES_THROTTLE_MS = 15_000;
const UPDATES_POLL_MS = 5000;

/** Cache des mises à jour d'un hôte ; relu périodiquement tant qu'une opération est en cours côté serveur. */
export function useWindowsUpdates(instanceId: string | undefined) {
  const [data, setData] = useState<UpdatesState | null>(null);
  const current = useRef(instanceId);
  const last = useRef(0);
  current.current = instanceId;
  const reload = useCallback(async () => {
    if (!instanceId) return;
    last.current = Date.now();
    try {
      const r = await apiFetch<UpdatesState>(`${API}/${instanceId}/updates`);
      if (current.current === instanceId && Array.isArray(r?.updates)) setData(r);
    } catch { /* l'état précédent reste affiché */ }
  }, [instanceId]);
  useEffect(() => { setData(null); void reload(); }, [reload]);
  useModuleEvents(MODULE, instanceId, (e) => {
    if (e.type.startsWith(`${MODULE}.updates.`) || (e.type === `${MODULE}.metrics` && Date.now() - last.current >= UPDATES_THROTTLE_MS)) void reload();
  });
  const busy = !!data?.running;
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => void reload(), UPDATES_POLL_MS);
    return () => clearInterval(timer);
  }, [busy, reload]);
  return { data, reload };
}

/** Dernier snapshot + historique, rechargés à chaque événement `windows.metrics`. */
export function useWindowsHost(instanceId: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [error, setError] = useState(false);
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
    if (e.type === `${MODULE}.metrics` && Date.now() - last.current >= THROTTLE_MS) void load();
  });
  return { snapshot, samples, error, reload: load, status: (snapshot?.status ?? 'unknown') as InstanceStatus };
}

/** Exécute une action serveur ; expose l'état occupé et le code d'erreur (jamais de message brut). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'error'); return undefined; } finally { setBusy(false); }
  }, []);
  const reset = useCallback(() => setError(null), []);
  return { run, reset, busy, error };
}
export const post = <T,>(url: string, json?: unknown) => apiFetch<T>(url, { method: 'POST', json: json ?? {} });

type T = TFunction<'mod:windows'>;
export const errText = (t: T, code: string | null) => (code ? t(`errors.${code}`, { defaultValue: code }) : '');

export function fmtUptime(sec: number | null | undefined, t: T) {
  if (sec === null || sec === undefined) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? t('unit.uptimeD', { d, h }) : h ? t('unit.uptimeH', { h, m }) : t('unit.uptimeM', { m });
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* HTTP simple : pas d'API Clipboard */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { ta.remove(); }
}
