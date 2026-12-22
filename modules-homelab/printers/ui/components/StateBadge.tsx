import { useTranslation } from 'react-i18next';
import type { PrinterState } from '../usePrinters';

const STYLE: Record<PrinterState, string> = { ready: 'bg-hud-ok', printing: 'bg-hud-accent', toner: 'bg-hud-warn', error: 'bg-hud-danger', offline: 'bg-hud-muted' };

/** Pastille d'état (couleur + texte : jamais la couleur seule). */
export default function StateBadge({ state }: { state: PrinterState | undefined }) {
  const { t } = useTranslation('mod:printers');
  const s = state ?? 'offline';
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" data-testid="pr-state" data-state={s}>
      <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${STYLE[s]} ${s === 'error' || s === 'offline' ? 'hud-pulse' : ''}`} />
      {t(`state.${s}`)}
    </span>
  );
}
