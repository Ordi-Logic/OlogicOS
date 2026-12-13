import { useCallback, useEffect, useState } from 'react';
import { apiFetch, useModuleEvents, type InstanceStatus } from '@ologicos/sdk';

export interface Sample { ts: string; ok: boolean; latencyMs: number | null; error?: string }
export interface Stats { count: number; uptimePct: number | null; avgMs: number | null; p95Ms: number | null; maxMs: number | null }

const API = '/api/modules/ping-monitor/instances';
const MAX = 120;

export function statsOf(samples: Sample[]): Stats {
  const lat = samples.filter((s) => s.ok && s.latencyMs !== null).map((s) => s.latencyMs as number).sort((a, b) => a - b);
  return {
    count: samples.length,
    uptimePct: samples.length ? Math.round((samples.filter((s) => s.ok).length / samples.length) * 1000) / 10 : null,
    avgMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null,
    p95Ms: lat.length ? lat[Math.min(lat.length - 1, Math.ceil(0.95 * lat.length) - 1)]! : null,
    maxMs: lat.length ? lat[lat.length - 1]! : null,
  };
}

/** Historique initial par REST, puis flux temps réel des échantillons (`ping-monitor.sample`). */
export function useTarget(instanceId: string | undefined) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [status, setStatus] = useState<InstanceStatus>('unknown');
  const [error, setError] = useState(false);

  useEffect(() => {
    setSamples([]); setStatus('unknown'); setError(false);
    if (!instanceId) return;
    let alive = true;
    Promise.all([
      apiFetch<{ samples: Sample[] }>(`${API}/${instanceId}/history?limit=${MAX}`),
      apiFetch<{ status: InstanceStatus }>(`${API}/${instanceId}/latest`),
    ]).then(([h, l]) => { if (alive) { setSamples(h.samples); setStatus(l.status); } }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [instanceId]);

  useModuleEvents('ping-monitor', instanceId, (e) => {
    if (e.type !== 'ping-monitor.sample' || !instanceId) return;
    const p = e.payload as unknown as Sample & { status: InstanceStatus };
    setSamples((cur) => [...cur, { ts: p.ts, ok: p.ok, latencyMs: p.latencyMs, error: p.error }].slice(-MAX));
    setStatus(p.status);
  });

  const checkNow = useCallback(async () => {
    if (!instanceId) return;
    await apiFetch(`${API}/${instanceId}/check`, { method: 'POST' }); // le résultat arrive aussi par le flux temps réel
  }, [instanceId]);

  return { samples, status, stats: statsOf(samples), last: samples.at(-1) ?? null, error, checkNow };
}

export const statusText: Record<InstanceStatus, string> = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' };
