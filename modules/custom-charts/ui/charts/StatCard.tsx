import type { ChartDef, SeriesResult } from '../types';
import { colorVar } from './colors';
import { deltaPct, fmt, lin, pathOf, segments } from './scale';

/** Carte KPI : valeur actuelle, variation sur la fenêtre, mini-courbe en arrière-plan. */
export function StatCard({ chart, results }: { chart: ChartDef; results: SeriesResult[] }) {
  const s = chart.series[0];
  const r = results[0];
  const pts = r?.points ?? [];
  const delta = deltaPct(pts);
  const vals = pts.filter((v): v is number => v !== null);
  const lo = vals.length ? Math.min(...vals) : 0; const hi = vals.length ? Math.max(...vals) : 1;
  const W = 200; const H = 60;
  const seg = segments(pts.map((v, i) => ({ x: lin(i, 0, Math.max(1, pts.length - 1), 0, W), y: v === null ? null : lin(v, lo, hi, H - 4, 8) })));
  const color = colorVar(s?.color);
  return (
    <div className="relative min-h-24 overflow-hidden rounded-md" data-testid="stat-card">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 h-3/5 w-full opacity-40" aria-hidden>
        {seg.map((sg, k) => <path key={k} d={`${pathOf(sg, true)}L${sg[sg.length - 1].x} ${H}L${sg[0].x} ${H}Z`} fill={color} fillOpacity="0.35" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />)}
      </svg>
      <div className="relative z-10 flex flex-col gap-0.5 p-2">
        <span className="truncate text-xs text-hud-muted">{s?.label}</span>
        <span className="text-3xl font-semibold tabular-nums text-hud-text">{fmt(r?.stats.last)}<span className="ml-1 text-base text-hud-muted">{s?.unit}</span></span>
        {delta !== null && (
          <span className={`text-xs tabular-nums ${delta > 0 ? 'text-hud-warn' : delta < 0 ? 'text-hud-ok' : 'text-hud-muted'}`} data-testid="stat-delta">
            {delta > 0 ? '▲' : delta < 0 ? '▼' : '■'} {Math.abs(delta).toFixed(1)} %
          </span>
        )}
      </div>
    </div>
  );
}
