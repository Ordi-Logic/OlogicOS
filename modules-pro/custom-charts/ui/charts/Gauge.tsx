import type { ChartDef, SeriesResult } from '../types';
import { colorVar } from './colors';
import { fmt, niceScale } from './scale';

const polar = (cx: number, cy: number, r: number, a: number) => [cx + r * Math.cos(a), cy - r * Math.sin(a)];
const arc = (cx: number, cy: number, r: number, a0: number, a1: number) => {
  const [x0, y0] = polar(cx, cy, r, a0); const [x1, y1] = polar(cx, cy, r, a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${Math.abs(a0 - a1) > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

/** Jauge en arc : valeur instantanée (dernière valeur) de la 1re série ; bornes = axe configuré, sinon 0–100 pour %, sinon auto. */
export function Gauge({ chart, results }: { chart: ChartDef; results: SeriesResult[] }) {
  const s = chart.series[0];
  const value = results[0]?.stats.last ?? null;
  const cfg = chart.yLeft ?? {};
  const auto = s?.unit === '%' ? { min: 0, max: 100 } : (() => { const sc = niceScale([results[0]?.stats.max ?? 0, s?.thresholdValue ?? 0], { min: 0 }); return { min: sc.min, max: sc.max }; })();
  const min = cfg.min ?? auto.min; const max = cfg.max ?? auto.max;
  const ratio = value === null ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min || 1)));
  const over = value !== null && s?.thresholdValue !== undefined && value >= s.thresholdValue;
  const color = over ? 'var(--hud-danger)' : colorVar(s?.color);
  return (
    <div className="flex flex-col items-center" data-testid="gauge">
      <svg viewBox="0 0 200 118" className="w-full max-w-64" role="img" aria-label={s?.label}>
        <path d={arc(100, 100, 80, Math.PI, 0)} fill="none" className="stroke-hud-border" strokeWidth="14" strokeLinecap="round" />
        {ratio > 0 && <path d={arc(100, 100, 80, Math.PI, Math.PI * (1 - ratio))} fill="none" stroke={color} strokeWidth="14" strokeLinecap="round" />}
        {s?.thresholdValue !== undefined && (() => {
          const a = Math.PI * (1 - Math.min(1, Math.max(0, (s.thresholdValue - min) / (max - min || 1))));
          const [x0, y0] = polar(100, 100, 70, a); const [x1, y1] = polar(100, 100, 90, a);
          return <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--hud-danger)" strokeWidth="2" />;
        })()}
        <text x="100" y="92" textAnchor="middle" fontSize="28" fontWeight="600" className="fill-hud-text">{fmt(value)}</text>
        <text x="100" y="112" textAnchor="middle" fontSize="12" className="fill-hud-muted">{s?.unit}</text>
        <text x="20" y="116" textAnchor="middle" fontSize="10" className="fill-hud-muted">{fmt(min)}</text>
        <text x="180" y="116" textAnchor="middle" fontSize="10" className="fill-hud-muted">{fmt(max)}</text>
      </svg>
      <span className="text-xs text-hud-muted">{s?.label}</span>
    </div>
  );
}
