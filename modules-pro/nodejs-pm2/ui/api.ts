import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, ApiError } from '@ologicos/sdk';

export const MODULE = 'nodejs-pm2';
export const MASK = '********';
export const base = (id: string) => `/api/modules/${MODULE}/${encodeURIComponent(id)}`;
export const appBase = (id: string, app: string) => `${base(id)}/apps/${encodeURIComponent(app)}`;

export interface Proc { pmId: number; name: string; pid: number | null; status: string; mode: 'fork' | 'cluster'; cpu: number; memory: number; uptime: number | null; restarts: number; unstableRestarts: number; nodeVersion: string | null; cwd: string | null; port: number | null }
export interface LaunchSettings {
  type: 'script' | 'npm'; entry: string; port: number | null; execMode: 'fork' | 'cluster'; instances: number | 'max'; args: string[]; nodeArgs: string[]; maxMemoryRestart: string | null; autorestart: boolean;
  maxRestarts: number; restartDelay: number; cronRestart: string | null; env: Record<string, string>; loadDotenv: boolean; buildScript: string | null; persistent: string[]; healthDelaySec: number;
}
export interface App { reachable?: boolean; name: string; settings: LaunchSettings | null; current: string | null; releases: string[]; version: string | null; scripts: { name: string; command: string }[] }
export interface Overview { node: string; pm2: string | null; processes: Proc[]; apps: App[]; error: string | null; runtime: 'native' | 'docker'; history: { ts: number; cpu: number; memory: number }[] }
export interface Operation { id: string; kind: string; app: string | null; status: 'running' | 'ok' | 'failed'; step: string | null; code: string | null; startedAt: string; log: string }

export const errCode = (e: unknown) => (e instanceof ApiError ? e.message : 'error');
export const errText = (t: TFunction, code: string) => t(`errors.${code}`, { defaultValue: code });
export const fmtBytes = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GiB` : `${Math.round(n / 1048576)} MiB`);
export function fmtUptime(since: number | null) {
  if (!since) return '—';
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`;
}

/** État de l'hôte, sondé toutes les 5 s. */
export function useOverview(instanceId: string | undefined) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(0);
  const reload = useCallback(async () => {
    if (!instanceId) return;
    const mine = alive.current;
    try {
      const o = await apiFetch<Overview>(`${base(instanceId)}/overview`);
      if (mine === alive.current) { setData(o); setError(null); }
    } catch (e) { if (mine === alive.current) setError(errCode(e)); }
  }, [instanceId]);
  useEffect(() => {
    alive.current += 1; setData(null); setError(null);
    void reload();
    const timer = setInterval(() => void reload(), 5000);
    return () => { alive.current += 1; clearInterval(timer); };
  }, [reload]);
  return { data, error, reload };
}

/** Suit une opération longue (sortie en direct) jusqu'à sa fin. */
export function useOperation(instanceId: string, onDone?: () => void) {
  const [op, setOp] = useState<Operation | null>(null);
  const [opId, setOpId] = useState<string | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!opId) return;
    let stop = false; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const o = await apiFetch<Operation>(`${base(instanceId)}/operations/${opId}`);
        if (stop) return;
        setOp(o);
        if (o.status !== 'running') { done.current?.(); return; }
      } catch { /* sondage suivant */ }
      timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [instanceId, opId]);
  const start = useCallback((id: string) => { setOp(null); setOpId(id); }, []);
  return { op, start, running: !!opId && (!op || op.status === 'running') };
}
