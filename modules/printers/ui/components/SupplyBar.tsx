import { useTranslation } from 'react-i18next';
import type { Supply } from '../usePrinters';

const INK: Record<string, string> = { black: 'bg-hud-ink-black', cyan: 'bg-hud-ink-cyan', magenta: 'bg-hud-ink-magenta', yellow: 'bg-hud-ink-yellow', other: 'bg-hud-accent' };

/** Jauge d'un consommable : pourcentage exact, « OK » (RFC 3805 : -3) ou inconnu ; repère du seuil d'alerte ; bac récupérateur = niveau de remplissage. */
export default function SupplyBar({ supply, lowPct, compact = false, testId }: { supply: Supply; lowPct?: number; compact?: boolean; testId?: string }) {
  const { t } = useTranslation('mod:printers');
  const full = supply.receptacle === true;
  const pct = supply.pct;
  const alert = pct !== null && (full ? pct >= 85 : lowPct !== undefined && (supply.kind === 'toner' || supply.kind === 'ink') && pct <= lowPct);
  const width = pct !== null ? pct : supply.state === 'ok' ? 100 : 0;
  const text = pct !== null ? `${pct} %` : supply.state === 'ok' ? t('supply.ok') : '—';
  return (
    <div data-testid={testId} data-color={supply.color} data-pct={pct ?? ''} className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-hud-muted">{compact ? t(`ink.${supply.color}`) : (supply.description || t(`kind.${supply.kind}`))}</span>
        <span className={`tabular-nums ${alert ? 'text-hud-danger' : 'text-hud-text'}`}>{full && pct !== null ? t('supply.full', { pct }) : text}</span>
      </div>
      <div role="meter" aria-label={supply.description || t(`kind.${supply.kind}`)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}
        className={`relative mt-1 ${compact ? 'h-1.5' : 'h-2.5'} overflow-hidden rounded-full border border-hud-border bg-hud-bg/40`}>
        <div className={`h-full ${alert ? 'bg-hud-danger' : INK[supply.color] ?? INK.other} ${supply.pct === null && supply.state === 'ok' ? 'opacity-40' : ''}`} style={{ width: `${width}%` }} />
        {!full && lowPct !== undefined && !compact && (supply.kind === 'toner' || supply.kind === 'ink') && <span aria-hidden="true" className="absolute inset-y-0 w-px bg-hud-warn" style={{ left: `${lowPct}%` }} />}
      </div>
    </div>
  );
}
