import { useId, useMemo, useState } from 'react';
import type { ChartDef, SeriesResult } from '../types';
import { colorVar } from './colors';
import { fmt, fmtTime, lin, niceScale, pathOf, segments, stack } from './scale';
import { useWidth } from './useWidth';

export const HEIGHTS = { compact: 120, normal: 180, tall: 280 } as const;
const M = { top: 8, bottom: 20, left: 44, rightAxis: 44, right: 10 };

export interface TimeChartProps {
  chart: ChartDef; results: SeriesResult[]; times: number[]; hover: number | null; onHover: (i: number | null) => void;
  onZoom?: (from: number, to: number) => void; bucketMs: number; locale?: string; heightOverride?: number;
}

/** Courbes / aires (empilées ou superposées) / barres (groupées ou empilées), double axe Y, seuils, réticule synchronisé. */
export function TimeChart({ chart, results, times, hover, onHover, onZoom, bucketMs, locale, heightOverride }: TimeChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const gid = useId().replace(/:/g, '');
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const H = heightOverride ?? HEIGHTS[chart.height];
  const n = times.length;
  const hasRight = chart.series.some((s) => s.yAxisId === 'right');
  const L = M.left; const R = width - (hasRight ? M.rightAxis : M.right); const T = M.top; const B = H - M.bottom;
  const isBar = chart.chartType === 'bar';
  const isArea = chart.chartType === 'area';
  const stacked = chart.stacked && (isBar || isArea);

  const model = useMemo(() => {
    const pts = chart.series.map((s, i) => ({ def: s, pts: results[i]?.points ?? [] }));
    const stacks = new Map<number, { base: (number | null)[]; top: (number | null)[] }>();
    if (stacked) for (const side of ['left', 'right'] as const) {
      const idx = pts.map((p, i) => (p.def.yAxisId === side ? i : -1)).filter((i) => i >= 0);
      stack(idx.map((i) => pts[i].pts)).forEach((s, k) => stacks.set(idx[k], s));
    }
    const vals = (side: 'left' | 'right') => pts.flatMap((p, i) => (p.def.yAxisId === side ? (stacked ? (stacks.get(i)?.top ?? []) : p.pts) : [])).filter((v): v is number => v !== null);
    const thr = (side: 'left' | 'right') => pts.flatMap((p) => (p.def.yAxisId === side && p.def.thresholdValue !== undefined ? [p.def.thresholdValue] : []));
    const mk = (side: 'left' | 'right') => {
      const v = [...vals(side), ...thr(side)];
      const cfg = side === 'left' ? chart.yLeft : chart.yRight;
      return niceScale(isBar && !stacked ? [0, ...v] : v, cfg ?? {});
    };
    return { pts, stacks, left: mk('left'), right: mk('right') };
  }, [chart, results, stacked, isBar]);

  const x = (i: number) => (isBar ? L + ((i + 0.5) / Math.max(1, n)) * (R - L) : lin(i, 0, Math.max(1, n - 1), L, R));
  const sc = (side: 'left' | 'right') => (side === 'left' ? model.left : model.right);
  const y = (v: number, side: 'left' | 'right') => lin(v, sc(side).min, sc(side).max, B, T);
  const idxAt = (clientX: number, rect: DOMRect) => {
    const px = ((clientX - rect.left) / rect.width) * width;
    const i = isBar ? Math.floor(((px - L) / (R - L)) * n) : Math.round(((px - L) / (R - L)) * (n - 1));
    return Math.max(0, Math.min(n - 1, i));
  };
  const span = n ? times[n - 1] - times[0] : 0;
  const xTicks = n ? [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (n - 1))) : [];
  const barW = isBar ? ((R - L) / Math.max(1, n)) * 0.8 / (stacked ? 1 : Math.max(1, chart.series.length)) : 0;

  return (
    <div ref={ref} className="relative w-full select-none" data-testid="time-chart">
      <svg width="100%" viewBox={`0 0 ${width} ${H}`} height={H} role="img" aria-label={chart.title.en || chart.title.fr}
        onMouseMove={(e) => { const i = idxAt(e.clientX, e.currentTarget.getBoundingClientRect()); onHover(i); setDrag((d) => (d ? { ...d, b: i } : d)); }}
        onMouseLeave={() => { onHover(null); setDrag(null); }}
        onMouseDown={(e) => { if (onZoom) { const i = idxAt(e.clientX, e.currentTarget.getBoundingClientRect()); setDrag({ a: i, b: i }); } }}
        onMouseUp={() => { if (drag && onZoom && Math.abs(drag.b - drag.a) >= 2) onZoom(times[Math.min(drag.a, drag.b)], times[Math.max(drag.a, drag.b)] + bucketMs); setDrag(null); }}>
        <defs>
          {chart.series.map((s, i) => (
            <linearGradient key={i} id={`${gid}g${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={colorVar(s.color)} stopOpacity="0.4" /><stop offset="100%" stopColor={colorVar(s.color)} stopOpacity="0.03" />
            </linearGradient>
          ))}
        </defs>
        {model.left.ticks.map((tk) => (
          <g key={`l${tk}`}>
            <line x1={L} x2={R} y1={y(tk, 'left')} y2={y(tk, 'left')} className="stroke-hud-border" strokeOpacity="0.6" strokeWidth="1" />
            <text x={L - 6} y={y(tk, 'left') + 3} textAnchor="end" fontSize="10" className="fill-hud-muted">{fmt(tk)}</text>
          </g>
        ))}
        {hasRight && model.right.ticks.map((tk) => (
          <text key={`r${tk}`} x={R + 6} y={y(tk, 'right') + 3} fontSize="10" className="fill-hud-muted">{fmt(tk)}</text>
        ))}
        {xTicks.map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} fontSize="10" className="fill-hud-muted">{fmtTime(times[i], span, locale)}</text>)}

        {model.pts.map(({ def, pts }, si) => {
          const st = model.stacks.get(si);
          const top = st?.top ?? pts;
          const color = colorVar(def.color);
          if (isBar) {
            return (
              <g key={si}>
                {pts.map((v, i) => {
                  if (v === null) return null;
                  const y0 = st ? y(st.base[i] ?? 0, def.yAxisId) : y(0, def.yAxisId);
                  const y1 = y(st ? (top[i] ?? 0) : v, def.yAxisId);
                  const bx = st ? x(i) - barW / 2 : x(i) - (barW * chart.series.length) / 2 + si * barW;
                  return <rect key={i} x={bx} y={Math.min(y0, y1)} width={Math.max(1, barW - 1)} height={Math.abs(y0 - y1)} fill={color} fillOpacity="0.8" />;
                })}
              </g>
            );
          }
          const seg = segments(top.map((v, i) => ({ x: x(i), y: v === null ? null : y(v, def.yAxisId) })));
          return (
            <g key={si}>
              {isArea && seg.map((sg, k) => {
                const line = pathOf(sg, chart.smooth);
                const baseY = st ? null : y(Math.max(sc(def.yAxisId).min, 0), def.yAxisId);
                if (baseY !== null) return <path key={k} d={`${line}L${sg[sg.length - 1].x} ${baseY}L${sg[0].x} ${baseY}Z`} fill={`url(#${gid}g${si})`} stroke="none" />;
                const lowerPts = sg.map((p) => { const i = Math.round(((p.x - L) / (R - L)) * (n - 1)); return { x: p.x, y: y(st!.base[i] ?? 0, def.yAxisId) }; }).reverse();
                return <path key={k} d={`${line}L${pathOf(lowerPts, false).slice(1)}Z`} fill={`url(#${gid}g${si})`} stroke="none" />;
              })}
              {seg.map((sg, k) => <path key={`p${k}`} d={pathOf(sg, chart.smooth)} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />)}
            </g>
          );
        })}

        {chart.series.map((s, i) => s.thresholdValue !== undefined && (
          <line key={`t${i}`} x1={L} x2={R} y1={y(s.thresholdValue, s.yAxisId)} y2={y(s.thresholdValue, s.yAxisId)} stroke={colorVar(s.thresholdColor ?? 'danger')} strokeDasharray="5 4" strokeWidth="1.2" data-testid="threshold" />
        ))}
        {drag && Math.abs(drag.b - drag.a) >= 1 && <rect x={x(Math.min(drag.a, drag.b))} y={T} width={Math.abs(x(drag.b) - x(drag.a))} height={B - T} className="fill-hud-accent" fillOpacity="0.15" />}
        {hover !== null && n > 0 && (
          <g pointerEvents="none">
            <line x1={x(hover)} x2={x(hover)} y1={T} y2={B} className="stroke-hud-accent" strokeOpacity="0.7" strokeDasharray="3 3" />
            {model.pts.map(({ def, pts }, si) => { const v = (model.stacks.get(si)?.top ?? pts)[hover]; return v === null || v === undefined ? null : <circle key={si} cx={x(hover)} cy={y(v, def.yAxisId)} r="3" fill={colorVar(def.color)} />; })}
          </g>
        )}
      </svg>
      {hover !== null && n > 0 && (
        <div className="pointer-events-none absolute top-1 z-10 min-w-28 rounded-md border border-hud-border bg-hud-surface-strong px-2 py-1 text-xs text-hud-text shadow-hud-glow"
          style={{ left: `${Math.min(70, Math.max(0, (x(hover) / width) * 100 + 2))}%` }} data-testid="chart-tooltip">
          <div className="text-hud-muted">{fmtTime(times[hover], span, locale)}</div>
          {chart.series.map((s, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: colorVar(s.color) }} />
              <span className="min-w-0 flex-1 truncate">{s.label}</span>
              <span className="tabular-nums">{fmt(results[i]?.points[hover])}{s.unit ? ` ${s.unit}` : ''}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
