import { useTranslation } from 'react-i18next';
import { IconButton } from '../../components/ui';
import type { AlertLevel } from './useInstanceAlerts';

export interface DotItem { id: string; name: string; alert?: AlertLevel }

/** Pagination HUD cliquable + barre de progression du minuteur d'auto-play. */
export function CarouselDots({ items, index, onSelect, running, autoPlay, intervalSec, onPrev, onNext, onToggle }: {
  items: DotItem[]; index: number; onSelect: (i: number) => void; running: boolean; autoPlay: boolean; intervalSec: number; onPrev: () => void; onNext: () => void; onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="widget-nodrag shrink-0 border-t border-hud-border px-3 pb-1.5 pt-1" data-testid="carousel-dots">
      {autoPlay && (
        <div className="mb-1 h-0.5 w-full overflow-hidden rounded bg-hud-border" aria-hidden="true">
          <div key={`${index}-${intervalSec}`} className="hud-progress h-full bg-hud-accent" data-paused={!running} style={{ animationDuration: `${intervalSec}s` }} />
        </div>
      )}
      <div className="flex items-center gap-1">
        <IconButton icon="chevronLeft" label={t('widgets.prev')} className="shrink-0" onClick={onPrev} />
        <div role="tablist" aria-label={t('widgets.pagination')} className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-1.5">
        {items.map((it, i) => {
          const active = i === index;
          const color = it.alert === 'error' ? 'bg-hud-danger' : it.alert === 'warning' ? 'bg-hud-warn' : active ? 'bg-hud-accent' : 'bg-hud-muted/50';
          const label = it.alert ? `${it.name} — ${t(it.alert === 'error' ? 'widgets.alertError' : 'widgets.alertWarning')}` : it.name;
          return (
            <button
              key={it.id} type="button" role="tab" aria-selected={active} aria-label={label} title={label}
              onClick={() => onSelect(i)}
              className="grid h-4 place-items-center px-0.5"
            >
              <span className={`block h-1.5 rounded-full transition-all ${active ? 'w-5' : 'w-2.5'} ${color} ${it.alert ? 'hud-pulse' : ''}`} />
            </button>
          );
        })}
        </div>
        <IconButton icon={autoPlay ? 'pause' : 'play'} label={t(autoPlay ? 'widgets.pause' : 'widgets.play')} className="shrink-0" aria-pressed={autoPlay} onClick={onToggle} />
        <IconButton icon="chevronRight" label={t('widgets.next')} className="shrink-0" onClick={onNext} />
      </div>
    </div>
  );
}
