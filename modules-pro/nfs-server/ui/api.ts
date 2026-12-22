import { useCallback, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '@ologicos/sdk';

export const base = '/api/modules/nfs-server';

export interface ExportState { name: string; state: string; access: string }
export interface NfsStatus {
  instanceId: string; name: string; node: string | null; state: 'ok' | 'degraded' | 'down' | 'unknown'; issues: string[]; errors: string[];
  port: number | null; portmapPort: number | null; bindAddress: string | null; authMode: 'guest' | 'idmap' | null; squash: 'root' | 'all' | 'none' | null;
  listening: boolean; listenCode: string | null; exports: ExportState[]; connections: number;
}
export interface Totals { connections: number; authOk: number; authFail: number; guest: number; readBytes: number; writeBytes: number; ops: number; peak: number }
export interface Stats { range: string; stepMs: number; totals: Totals; series: { t: number; connections: number; readBytes: number; writeBytes: number; authFail: number }[] }
export interface AccessLog { ts: string; ip?: string; uid: number | null; gid: number | null; export: string; user: string | null; ok: boolean; anon: boolean; node: string }
export interface ExportView { name: string; path: string; source: string; rootPath: string; access: 'none' | 'read' | 'write'; restricted: boolean; userFolder: boolean }
export interface IdmapView { uid: number; gid: number | null; userId: string; active: boolean; role: string | null }
export interface Export { name: string; source: string; rootPath: string; access: 'none' | 'read' | 'write'; users: string[]; userFolder?: boolean; ipAllow: string[]; ipDeny: string[] }
export interface IdmapRow { uid: string; gid: string; userId: string }

export const errCode = (e: unknown) => (e instanceof ApiError ? e.message : 'FAILED');

/** GET périodique d'une route du module. `path` null = inactif. */
export function usePolled<T>(path: string | null, refreshMs = 10_000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!path) return Promise.resolve();
    return apiFetch<T>(path).then((d) => { setData(d); setError(null); }).catch((e) => setError(errCode(e)));
  }, [path]);
  useEffect(() => {
    setData(null); setError(null);
    if (!path) return undefined;
    void load();
    const id = setInterval(() => void load(), refreshMs);
    return () => clearInterval(id);
  }, [path, load, refreshMs]);
  return { data, error, reload: load };
}

export const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MiB` : `${(n / 1073741824).toFixed(2)} GiB`);
