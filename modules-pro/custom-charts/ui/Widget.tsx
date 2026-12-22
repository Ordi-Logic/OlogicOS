import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { BoardGrid } from './ChartPanel';
import { useBoard, useQueryData } from './api';
import { WIDGET_RANGES, type Range } from './types';

/** Vue bureau : les graphiques de l'instance en grille multi-graphiques, fenêtre rapide, survol synchronisé, rafraîchissement temps réel. */
export default function Widget({ instanceId, compact = false }: WidgetProps) {
  const { t, i18n } = useTranslation('mod:custom-charts');
  const { data: instances = [] } = useInstances('custom-charts');
  const inst = instances.find((i) => i.id === instanceId);
  const { data, error } = useBoard(instanceId);
  const [picked, setPicked] = useState<Range | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const range: Range = picked ?? (data?.config.defaultRange && WIDGET_RANGES.includes(data.config.defaultRange) ? data.config.defaultRange : '6h');
  const { result, error: qError } = useQueryData(instanceId, range, { refreshSec: data?.config.refreshSec, enabled: !!data && data.board.charts.length > 0 });
  const board = useMemo(() => data?.board, [data]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto p-2 text-hud-text" data-testid="charts-widget">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-hud-primary">{inst?.name ?? data?.name ?? t('widget.title')}</span>
        {result?.partial && <span className="text-xs text-hud-warn" title={t('widget.partialHint')}>{t('widget.partial')}</span>}
        <div className="flex overflow-hidden rounded-md border border-hud-border text-xs" role="group" aria-label={t('range.label')}>
          {WIDGET_RANGES.map((r) => (
            <button key={r} type="button" onClick={() => setPicked(r)} aria-pressed={r === range}
              className={`px-2 py-0.5 ${r === range ? 'bg-hud-accent text-hud-accent-contrast' : 'text-hud-muted hover:text-hud-text'}`}>{t(`range.${r}`)}</button>
          ))}
        </div>
        {inst && <StatusDot status={inst.status} label={false} />}
      </div>
      {error || qError ? <p className="text-xs text-hud-danger">{t('loadError')}</p>
        : !board ? <p className="text-xs text-hud-muted">{t('loading')}</p>
          : !board.charts.length ? <p className="text-xs text-hud-muted" data-testid="charts-empty">{t('widget.empty')}</p>
            : <BoardGrid board={board} result={result} hover={hover} onHover={setHover} lang={i18n.language} compact={compact} />}
    </div>
  );
}
