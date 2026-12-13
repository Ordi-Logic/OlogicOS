import { useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export interface Metrics {
  ts: string; host: string; uptimeSec: number; breaches: string[];
  cpu: { pct: number; cores: number; load: number[] };
  memory: { pct: number; totalBytes: number; usedBytes: number };
  disk: { path: string; pct?: number; totalBytes?: number; usedBytes?: number; error?: string };
}
export interface Point { ts: string; cpu: number; mem: number; disk: number | null }

const API = '/api/modules/system-health/instances';
const MAX = 120;
const toPoint = (m: Metrics): Point => ({ ts: m.ts, cpu: m.cpu.pct, mem: m.memory.pct, disk: m.disk.pct ?? null });

export function useMetrics(instanceId: string | undefined) {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [points, setPoints] = useState<Point[]>([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    setMetrics(null); setPoints([]); setError(false);
    if (!instanceId) return;
    let alive = true;
    Promise.all([
      apiFetch<{ metrics: Metrics }>(`${API}/${instanceId}/latest`),
      apiFetch<{ samples: Point[] }>(`${API}/${instanceId}/history?limit=${MAX}`),
    ]).then(([l, h]) => { if (alive) { setMetrics(l.metrics); setPoints(h.samples); } }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [instanceId]);

  useModuleEvents('system-health', instanceId, (e) => {
    if (e.type !== 'system-health.metrics') return;
    const m = e.payload as unknown as Metrics;
    setMetrics(m);
    setPoints((cur) => [...cur, toPoint(m)].slice(-MAX));
  });

  const status: InstanceStatus = !metrics ? 'unknown' : metrics.breaches.length ? 'degraded' : 'ok';
  return { metrics, points, status, error };
}

export const gib = (b: number) => `${(b / 1024 ** 3).toFixed(1)}`;
export function duration(sec: number, t: TFunction): string {
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? t('uptimeDH', { d, h }) : h > 0 ? t('uptimeHM', { h, m }) : t('uptimeM', { m });
}
