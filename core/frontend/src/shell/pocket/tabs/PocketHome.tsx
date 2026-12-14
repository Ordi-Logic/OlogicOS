import { useTranslation } from 'react-i18next';
import { ModuleWidgetWrapper } from '../../widgets/ModuleWidgetWrapper';
import { ROW_GAP, ROW_HEIGHT, useDesktop } from '../../../store/desktop';
import { IncidentBanner } from './IncidentBanner';
import { QuickActionGrid } from './QuickActionGrid';

const heightOf = (h: number) => Math.min(480, Math.max(220, h * (ROW_HEIGHT + ROW_GAP)));

/** Onglet « Pocket » : incidents, actions rapides, puis les widgets épinglés du bureau actif empilés sur une colonne. */
export function PocketHome() {
  const { t } = useTranslation();
  const widgets = useDesktop((s) => s.widgets);
  return (
    <div className="flex flex-col gap-5 p-3">
      <IncidentBanner />
      <QuickActionGrid />
      <section aria-label={t('pocket.widgets.title')}>
        <h2 className="hud-label mb-2">{t('pocket.widgets.title')}</h2>
        {widgets.length === 0 ? <p className="text-sm text-hud-muted">{t('pocket.widgets.empty')}</p> : (
          <div className="flex flex-col gap-3">
            {widgets.map((w) => <div key={w.id} style={{ height: heightOf(w.h) }}><ModuleWidgetWrapper entry={w} editing={false} /></div>)}
          </div>
        )}
      </section>
    </div>
  );
}
