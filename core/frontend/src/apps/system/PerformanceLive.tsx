import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { Button } from '../../components/ui';
import { Sparkline } from '../../components/charts';
import { Notice, Section, errText } from './shared';

interface Point { ts: number; lagMs: { mean: number; p50: number; p99: number; max: number }; heapUsedMB: number; heapTotalMB: number; rssMB: number; cpuPct: number }
interface SimResult {
  reason: string; instances: number; durationSec: number; ticks: number; throughputPerSec: number; failures: number; skippedCycles: number; breakersOpened: number;
  lagMs: { baselineP99: number | null; p99Max: number; p50Median: number }; cpuPct: number; rssMB: { min: number | null; max: number }; verdict: 'ok' | 'degraded' | 'overload';
}
interface SimStatus { state: 'idle' | 'running'; elapsedSec?: number; durationSec?: number; instances?: number; ticks?: number; lagP99Ms?: number; result?: SimResult | null }
interface Perf {
  node: { current: Point; history: Point[] };
  scheduler: {
    enabled: boolean; instances?: number | null; jobs?: number; workers?: { running: number; max: number }; queue?: { waiting: number; queuedJobs: number };
    protocols?: Record<string, { max: number; running: number; waiting: number }>; skippedCycles?: number; breakers?: { open: number };
    modules?: { moduleId: string; jobs: number; avgDurationMs: number | null }[];
  };
  simulation: SimStatus | null;
}

const stat = (label: string, v: number | string, tone = '') => (
  <div className="rounded-md border border-hud-border p-2"><div className="hud-label">{label}</div><div className={`text-lg tabular-nums ${tone}`}>{v}</div></div>
);

/** Télémétrie du moteur Node.js + état détaillé du scheduler (rafraîchi toutes les 5 s). */
export function EngineTelemetry() {
  const { t } = useTranslation();
  const { data } = useQuery({ queryKey: ['system-performance'], queryFn: () => apiFetch<Perf>('/api/system/performance'), refetchInterval: 5000 });
  if (!data) return null;
  const c = data.node.current; const h = data.node.history; const s = data.scheduler;
  const lagTone = c.lagMs.p99 >= 100 ? 'text-hud-danger' : c.lagMs.p99 >= 50 ? 'text-hud-warn' : 'text-hud-ok';
  return (
    <Section title={t('system.perf.engine')} hint={t('system.perf.engineHint')}>
      <div className="grid grid-cols-4 gap-2">
        {stat(t('system.perf.lagP99'), `${c.lagMs.p99} ms`, lagTone)}{stat(t('system.perf.heap'), `${c.heapUsedMB} / ${c.heapTotalMB} MB`)}
        {stat(t('system.perf.rss'), `${c.rssMB} MB`)}{stat(t('system.perf.cpu'), `${c.cpuPct} %`)}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><div className="hud-label">{t('system.perf.lagTrend')}</div><Sparkline label={t('system.perf.lagTrend')} values={h.map((p) => p.lagMs.p99)} min={0} /></div>
        <div><div className="hud-label">{t('system.perf.rssTrend')}</div><Sparkline label={t('system.perf.rssTrend')} values={h.map((p) => p.rssMB)} /></div>
      </div>
      {s.enabled && (
        <>
          <div className="grid grid-cols-5 gap-2">
            {stat(t('system.perf.activeInstances'), s.instances ?? '—')}{stat(t('system.perf.workers'), `${s.workers?.running}/${s.workers?.max}`)}
            {stat(t('system.perf.queue'), s.queue?.waiting ?? 0)}{stat(t('system.perf.breakers'), s.breakers?.open ?? 0, s.breakers?.open ? 'text-hud-warn' : '')}
            {stat(t('system.perf.skipped'), s.skippedCycles ?? 0)}
          </div>
          {s.protocols && (
            <ul className="text-xs">{Object.entries(s.protocols).map(([k, p]) => (
              <li key={k} className="flex justify-between border-t border-hud-border/60 py-1"><span>{t(`system.perf.proto.${k}`, { defaultValue: k })}</span><span className="tabular-nums">{p.running}/{p.max} · {t('system.perf.waiting')} {p.waiting}</span></li>
            ))}</ul>
          )}
          {!!s.modules?.length && (
            <div>
              <h4 className="hud-label mb-1">{t('system.perf.avgPerModule')}</h4>
              <ul className="text-xs">{s.modules.map((m) => <li key={m.moduleId} className="flex justify-between border-t border-hud-border/60 py-1"><span>{m.moduleId} ({m.jobs})</span><span className="tabular-nums">{m.avgDurationMs === null ? '—' : `${m.avgDurationMs} ms`}</span></li>)}</ul>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

const SIZES = [50, 100, 200];

/** Simulateur de charge (admin) : instances virtuelles, aucune écriture dans les vraies instances. */
export function LoadSimulator() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [n, setN] = useState(50);
  const { data } = useQuery({
    queryKey: ['loadsim'], queryFn: () => apiFetch<SimStatus>('/api/system/performance/simulation'),
    refetchInterval: (q) => (q.state.data?.state === 'running' ? 1000 : 5000),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['loadsim'] });
  const start = useMutation({ mutationFn: () => apiFetch('/api/system/performance/simulate', { method: 'POST', json: { instances: n, durationSec: 60 } }), onSuccess: refresh });
  const stop = useMutation({ mutationFn: () => apiFetch('/api/system/performance/simulate', { method: 'DELETE' }), onSuccess: refresh });
  const running = data?.state === 'running';
  const r = data?.result;
  const tone = r?.verdict === 'ok' ? 'ok' : 'error';
  return (
    <Section title={t('system.perf.sim.title')} hint={t('system.perf.sim.hint')}>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm">{t('system.perf.sim.count')}
          <select value={n} disabled={running} onChange={(e) => setN(Number(e.target.value))} className="rounded-md border border-hud-border bg-hud-surface px-2 py-1">
            {SIZES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        {running
          ? <Button type="button" variant="danger" onClick={() => stop.mutate()} disabled={stop.isPending}>{t('system.perf.sim.stop')}</Button>
          : <Button type="button" variant="primary" onClick={() => start.mutate()} disabled={start.isPending}>{t('system.perf.sim.start')}</Button>}
        {running && <span className="text-sm tabular-nums text-hud-muted">{t('system.perf.sim.progress', { elapsed: data?.elapsedSec ?? 0, total: data?.durationSec ?? 60, ticks: data?.ticks ?? 0, lag: data?.lagP99Ms ?? 0 })}</span>}
      </div>
      {(start.isError || stop.isError) && <Notice kind="error">{errText(t, start.error ?? stop.error)}</Notice>}
      {!running && r && (
        <div className="space-y-2">
          <Notice kind={tone}>{t(`system.perf.sim.verdict.${r.verdict}`)}</Notice>
          <div className="grid grid-cols-4 gap-2">
            {stat(t('system.perf.sim.lagMax'), `${r.lagMs.p99Max} ms`)}{stat(t('system.perf.sim.lagBase'), r.lagMs.baselineP99 === null ? '—' : `${r.lagMs.baselineP99} ms`)}
            {stat(t('system.perf.cpu'), `${r.cpuPct} %`)}{stat(t('system.perf.rss'), `${r.rssMB.min ?? '—'} → ${r.rssMB.max} MB`)}
            {stat(t('system.perf.sim.throughput'), `${r.throughputPerSec}/s`)}{stat(t('system.perf.sim.failures'), r.failures)}
            {stat(t('system.perf.skipped'), r.skippedCycles)}{stat(t('system.perf.breakers'), r.breakersOpened)}
          </div>
        </div>
      )}
    </Section>
  );
}
