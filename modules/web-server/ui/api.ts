import { useCallback, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '@ologicos/sdk';

export const base = '/api/modules/web-server';

export interface Listen { port: number; listening: boolean; code: string | null }
export interface SiteStatus {
  instanceId: string; name: string; node: string | null; state: 'ok' | 'degraded' | 'down' | 'unknown'; issues: string[]; errors: string[];
  hosts: string[]; isDefault: boolean; source: string; auth: { basic: boolean; token: boolean; sso?: boolean } | null;
  data?: { enabled: boolean; sources: { alias: string; tables: number }[] } | null;
  api?: { enabled: boolean; prefix: string; docs: boolean; tables: number; rateLimitPerMin: number; endpoints: { method: string; path: string; op: string; table: string }[] } | null;
  http: Listen | null; https: Listen | null; certNotAfter: string | null; tlsDays: number | null; connections: number;
}
export interface Totals {
  req: number; bytes: number; classes: Record<string, number>; codes: Record<string, number>; https: number; authFail: number; denied: number; notModified: number;
  range: number; peakConnections: number; uniqueVisitors: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null;
}
export interface Stats {
  range: string; stepMs: number; totals: Totals;
  series: { t: number; req: number; bytes: number; errors4: number; errors5: number; p95: number | null }[];
  topPaths: { key: string; n: number; bytes: number }[]; topFiles: { key: string; n: number; bytes: number }[]; topIps?: { key: string; n: number; bytes: number }[];
}
export interface LogEntry { ts: string; ip: string; method: string; path: string; status: number; bytes: number; ms: number; user: string | null; host: string }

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
