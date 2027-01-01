import { useTranslation } from 'react-i18next';
import { Button, Modal, inputClass } from '../../components/ui';
import { tm } from '../../i18n';
import { INTERVALS_SEC, type WidgetPatch } from '../../store/desktop';
import { DISPLAY_MODES, type DisplayMode, type Instance } from '../../types';
import { MAX_COLUMNS } from './resolveMode';

export interface WidgetSettingsProps {
  moduleId: string;
  title: string;
  onPatch: (patch: WidgetPatch) => void;
  onClose: () => void;
  /** Chaque réglage absent n'est pas proposé. */
  instance?: { options: Instance[]; value: string };
  variant?: { options: { id: string }[]; value: string; onChange: (id: string) => void };
  displayMode?: DisplayMode;
  chooser?: { instances: Instance[]; selected: string[] };
  columns?: { value?: number; max: number };
  carousel?: { autoPlay: boolean; intervalSec: number };
}

/** Choix des instances affichées. `onChange(undefined)` = toutes, y compris celles ajoutées plus tard. */
function InstanceChooser({ instances, selected, onChange, onClose }: { instances: Instance[]; selected: string[]; onChange: (ids: string[] | undefined) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const set = (ids: string[]) => onChange(instances.every((i) => ids.includes(i.id)) ? undefined : ids);
  return (
    <fieldset className="flex flex-col gap-1" data-testid="widget-instance-chooser">
      <legend className="hud-label mb-1">{t('widgets.includedInstances')}</legend>
      {instances.map((i) => {
        const checked = selected.includes(i.id);
        return (
          <div key={i.id} className="flex items-center gap-2 rounded px-1 hover:bg-hud-accent/10">
            <label className="flex min-w-0 flex-1 items-center gap-2 py-1 text-sm">
              <input type="checkbox" checked={checked} disabled={checked && selected.length === 1}
                onChange={() => set(checked ? selected.filter((id) => id !== i.id) : [...selected, i.id])} />
              <span className="truncate">{i.name}</span>
            </label>
            <button type="button" className="rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted hover:text-hud-primary" aria-label={`${t('widgets.onlyThis')} — ${i.name}`} onClick={() => { set([i.id]); onClose(); }}>
              {t('widgets.onlyThis')}
            </button>
          </div>
        );
      })}
      <div className="flex justify-end">
        <Button onClick={() => onChange(undefined)}>{t('widgets.showAll')}</Button>
      </div>
    </fieldset>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="hud-label">{label}</span>
      {children}
    </label>
  );
}

/** Réglages d'un widget épinglé (bouton engrenage) : chaque changement s'applique immédiatement. */
export function WidgetSettingsDialog({ moduleId, title, onPatch, onClose, instance, variant, displayMode, chooser, columns, carousel }: WidgetSettingsProps) {
  const { t } = useTranslation();
  return (
    <Modal title={t('widgets.settingsTitle', { name: title })} onClose={onClose}>
      <div className="flex flex-col gap-3" data-testid="widget-settings">
        {instance && (
          <Field label={t('widgets.instance')}>
            <select className={inputClass} value={instance.value} onChange={(e) => onPatch({ targetInstanceId: e.target.value })}>
              {!instance.value && <option value="">…</option>}
              {instance.options.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          </Field>
        )}
        {displayMode && (
          <Field label={t('widgets.displayMode')}>
            <select className={inputClass} value={displayMode} onChange={(e) => onPatch({ displayMode: e.target.value as DisplayMode })}>
              {DISPLAY_MODES.map((m) => <option key={m} value={m}>{t(`widgets.modes.${m}`)}</option>)}
            </select>
          </Field>
        )}
        {variant && (
          <Field label={t('widgets.variant')}>
            <select className={inputClass} value={variant.value} onChange={(e) => variant.onChange(e.target.value)}>
              <option value="">{t('widgets.variantDefault')}</option>
              {variant.options.map((v) => <option key={v.id} value={v.id}>{tm(moduleId, `widgetVariants.${v.id}`, v.id)}</option>)}
            </select>
          </Field>
        )}
        {columns && (
          <Field label={t('widgets.columns')}>
            <select className={inputClass} value={columns.value ?? ''} onChange={(e) => onPatch({ columns: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">{t('widgets.columnsAuto')}</option>
              {Array.from({ length: MAX_COLUMNS }, (_, n) => n + 1).filter((n) => n <= columns.max || n === columns.value).map((n) => <option key={n} value={n}>{t('widgets.columnCount', { count: n })}</option>)}
            </select>
          </Field>
        )}
        {carousel && (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={carousel.autoPlay} onChange={(e) => onPatch({ carouselAutoPlay: e.target.checked })} />
              {t('widgets.autoPlay')}
            </label>
            <Field label={t('widgets.interval')}>
              <select className={inputClass} value={carousel.intervalSec} onChange={(e) => onPatch({ carouselIntervalSec: Number(e.target.value) })}>
                {[...new Set<number>([...INTERVALS_SEC, carousel.intervalSec])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{t('widgets.seconds', { count: s })}</option>)}
              </select>
            </Field>
          </>
        )}
        {chooser && <InstanceChooser instances={chooser.instances} selected={chooser.selected} onChange={(ids) => onPatch({ includedInstanceIds: ids })} onClose={onClose} />}
        <div className="flex justify-end">
          <Button variant="primary" onClick={onClose}>{t('widgets.done')}</Button>
        </div>
      </div>
    </Modal>
  );
}
