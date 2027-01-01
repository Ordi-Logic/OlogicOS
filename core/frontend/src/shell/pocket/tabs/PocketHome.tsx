import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../../components/Icon';
import { Button, IconButton, inputClass } from '../../../components/ui';
import { useModules } from '../../../sdk/data';
import { MOBILE_HEIGHT_ROWS, ROW_GAP, ROW_HEIGHT, mobileSorted, useDesktop } from '../../../store/desktop';
import { MOBILE_HEIGHTS, type MobileHeight } from '../../../types';
import { AddWidgetDialog } from '../../WidgetGrid';
import { ModuleWidgetWrapper } from '../../widgets/ModuleWidgetWrapper';
import { IncidentBanner } from './IncidentBanner';
import { PocketDesktopBar } from './PocketDesktopBar';
import { QuickActionGrid } from './QuickActionGrid';

const heightOf = (h: number) => Math.min(480, Math.max(220, h * (ROW_HEIGHT + ROW_GAP)));

/** Onglet « Pocket » : incidents, actions rapides, puis les widgets du bureau choisi sur cet appareil, empilés sur une colonne. */
export function PocketHome() {
  const { t } = useTranslation();
  const placed = useDesktop((s) => s.widgets);
  const swap = useDesktop((s) => s.swapMobileOrder);
  const update = useDesktop((s) => s.updateWidget);
  const { data: modules } = useModules();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  // Les widgets d'un module masqué restent enregistrés, ils ne sont juste pas affichés.
  const widgets = useMemo(() => mobileSorted(placed).filter((w) => !modules?.some((m) => m.id === w.moduleId && m.hidden)), [placed, modules]);

  return (
    <div className="flex flex-col gap-5 p-3">
      <IncidentBanner />
      <QuickActionGrid />
      <section aria-label={t('pocket.widgets.title')}>
        <h2 className="hud-label mb-2">{t('pocket.widgets.title')}</h2>
        <PocketDesktopBar editing={editing} onToggleEditing={() => setEditing((v) => !v)} />
        {widgets.length === 0 && <p className="text-sm text-hud-muted">{t('pocket.widgets.empty')}</p>}
        <div className="flex flex-col gap-3">
          {widgets.map((w, index) => {
            const rows = w.mobileHeight ? MOBILE_HEIGHT_ROWS[w.mobileHeight] : w.h;
            const move = (to: number) => swap(w.id, widgets[to]!.id);
            return (
              <div key={w.id} data-testid="pocket-widget">
                {editing && (
                  <div className="mb-1 flex items-center gap-2">
                    <IconButton icon="chevronUp" label={t('pocket.widgets.moveUp')} className="!h-11 !w-11 border border-hud-border" disabled={index === 0} onClick={() => move(index - 1)} />
                    <IconButton icon="chevronDown" label={t('pocket.widgets.moveDown')} className="!h-11 !w-11 border border-hud-border" disabled={index === widgets.length - 1} onClick={() => move(index + 1)} />
                    <select className={`${inputClass} ml-auto min-h-11`} aria-label={t('pocket.widgets.height')} value={w.mobileHeight ?? ''}
                      onChange={(e) => update(w.id, { mobileHeight: (e.target.value || undefined) as MobileHeight | undefined })}>
                      <option value="">{t('pocket.widgets.heights.auto')}</option>
                      {MOBILE_HEIGHTS.map((s) => <option key={s} value={s}>{t(`pocket.widgets.heights.${s}`)}</option>)}
                    </select>
                  </div>
                )}
                {/* La hauteur mobile est transmise au cadre : le mode « auto » (liste ou carrousel) en tient compte. */}
                <div style={{ height: heightOf(rows) }}><ModuleWidgetWrapper entry={{ ...w, h: rows }} editing={editing} /></div>
              </div>
            );
          })}
        </div>
        {editing && (
          <Button variant="primary" className="mt-3 min-h-11 w-full" onClick={() => setAdding(true)}><Icon name="plus" size={16} />{t('widgets.add')}</Button>
        )}
        {adding && <AddWidgetDialog onClose={() => setAdding(false)} />}
      </section>
    </div>
  );
}
