import { useTranslation } from 'react-i18next';
import { Gauge } from './charts/Gauge';
import { StatCard } from './charts/StatCard';
import { TimeChart } from './charts/TimeChart';
import { colorVar } from './charts/colors';
import { fmt } from './charts/scale';
import type { ChartDef, QueryResult } from './types';

export const titleOf = (c: ChartDef, lang: string) => (lang.startsWith('fr') ? c.title.fr || c.title.en : c.title.en || c.title.fr);

/** Légende : couleur, libellé, unité et min / moy / max (+ dernière valeur). */
export function Legend({ chart, result, compact }: { chart: ChartDef; result: QueryResult['charts'][number] | undefined; compact?: boolean }) {
  const { t } = useTranslation('mod:custom-charts');
  return (
    <ul className="mt-1 flex flex-col gap-0.5 text-xs" data-testid="legend">
      {chart.series.map((s, i) => {
        const st = result?.series[i]?.stats;
        const err = result?.series[i]?.error;
        return (
          <li key={s.id ?? i} className="flex flex-wrap items-center gap-x-2">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: colorVar(s.color) }} />
            <span className="min-w-0 flex-1 truncate text-hud-text">{s.label}{s.yAxisId === 'right' ? ' ▸' : ''}</span>
            {err ? <span className="text-hud-warn">{t(`errors.${err}`, { defaultValue: t('errors.query_failed') })}</span> : !compact && (
              <span className="tabular-nums text-hud-muted">
                {t('legend.min')} {fmt(st?.min)} · {t('legend.avg')} {fmt(st?.avg)} · {t('legend.max')} {fmt(st?.max)}{s.unit ? ` ${s.unit}` : ''}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface ChartPanelProps {
  chart: ChartDef; result: QueryResult | null; hover: number | null; onHover: (i: number | null) => void;
  onZoom?: (from: number, to: number) => void; lang: string; compact?: boolean;
}

export function ChartPanel({ chart, result, hover, onHover, onZoom, lang, compact }: ChartPanelProps) {
  const { t } = useTranslation('mod:custom-charts');
  const r = result?.charts.find((c) => c.id === chart.id);
  const title = titleOf(chart, lang);
  const empty = !chart.series.length;
  return (
    <section className="flex min-w-0 flex-col rounded-md border border-hud-border bg-hud-surface p-2" data-testid={`chart-${chart.id}`}>
      {title && <h3 className="mb-1 truncate text-sm font-medium text-hud-primary">{title}</h3>}
      {empty ? <p className="py-6 text-center text-xs text-hud-muted">{t('chart.noSeries')}</p>
        : !result || !r ? <p className="py-6 text-center text-xs text-hud-muted">{t('loading')}</p>
          : chart.chartType === 'gauge' ? <Gauge chart={chart} results={r.series} />
            : chart.chartType === 'stat-sparkline' ? <StatCard chart={chart} results={r.series} />
              : <TimeChart chart={chart} results={r.series} times={result.times} hover={hover} onHover={onHover} onZoom={onZoom} bucketMs={result.bucketMs} locale={lang} heightOverride={compact ? 110 : undefined} />}
      {!empty && chart.chartType !== 'stat-sparkline' && <Legend chart={chart} result={r} compact={compact || chart.chartType === 'gauge'} />}
    </section>
  );
}

/** Grille responsive du tableau : colonnes, gridSpan, réticule synchronisé entre graphiques. */
export function BoardGrid({ board, result, hover, onHover, onZoom, lang, compact }: { board: { cols: number; charts: ChartDef[] }; result: QueryResult | null; hover: number | null; onHover: (i: number | null) => void; onZoom?: (a: number, b: number) => void; lang: string; compact?: boolean }) {
  const cols = compact ? 1 : board.cols;
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} data-testid="board-grid">
      {board.charts.map((c) => (
        <div key={c.id} style={{ gridColumn: `span ${Math.min(c.gridSpan, cols)} / span ${Math.min(c.gridSpan, cols)}` }} className="min-w-0">
          <ChartPanel chart={c} result={result} hover={hover} onHover={onHover} onZoom={onZoom} lang={lang} compact={compact} />
        </div>
      ))}
    </div>
  );
}
