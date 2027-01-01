import { useMemo, useState } from 'react';
import ReactGridLayout, { useContainerWidth } from 'react-grid-layout';
import { useTranslation } from 'react-i18next';
import { Icon } from '../components/Icon';
import { Button, Modal, inputClass } from '../components/ui';
import { InstancePicker } from '../components/InstancePicker';
import { useInstances, useModules } from '../sdk/data';
import { registry } from '../registry';
import { tm } from '../i18n';
import { COLS, MIN_H, ROW_GAP, ROW_HEIGHT, useDesktop } from '../store/desktop';
import { useKiosk } from '../store/kiosk';
import { DISPLAY_MODES, type DisplayMode } from '../types';
import { ModuleWidgetWrapper } from './widgets/ModuleWidgetWrapper';

const MIN_WIDGET_PX = 230;

/** Nombre de colonnes selon la largeur disponible (la disposition enregistrée reste sur 12 colonnes). */
export function colsForWidth(width: number): number {
  if (width >= 1280) return COLS;
  if (width >= 1000) return 8;
  if (width >= 720) return 6;
  if (width >= 480) return 2;
  return 1;
}

interface Item { i: string; x: number; y: number; w: number; h: number; minW: number; minH: number }

/** Disposition dérivée pour une grille réduite : largeurs proportionnelles, rangées remplies dans l'ordre de lecture. */
export function responsiveLayout(items: Item[], cols: number, width = 0): Item[] {
  if (cols === COLS) return items;
  // Un widget doit rester lisible : largeur minimale en pixels, quelle que soit sa largeur enregistrée.
  const colPx = width > 0 ? width / cols : MIN_WIDGET_PX;
  const minW = Math.min(cols, Math.max(1, Math.ceil(MIN_WIDGET_PX / colPx)));
  const ordered = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: Item[] = [];
  let x = 0, y = 0, rowH = 0;
  for (const it of ordered) {
    const w = Math.min(cols, Math.max(minW, Math.round((it.w * cols) / COLS)));
    if (x + w > cols) { y += rowH; x = 0; rowH = 0; }
    out.push({ ...it, x, y, w, minW });
    x += w; rowH = Math.max(rowH, it.h);
  }
  return out;
}

/** Grille de widgets du bureau : glisser/redimensionner uniquement en mode « Organiser ». */
export function WidgetGrid() {
  const { t } = useTranslation();
  const { widgets: placed, editing: editRequested, applyLayout } = useDesktop();
  // Les widgets d'un module masqué restent enregistrés (ils reviennent tels quels), ils ne sont juste pas affichés.
  const { data: modules } = useModules();
  const widgets = useMemo(() => placed.filter((w) => !modules?.some((m) => m.id === w.moduleId && m.hidden)), [placed, modules]);
  const kiosk = useKiosk((s) => s.active);
  const editing = editRequested && !kiosk;
  const { width, containerRef, mounted } = useContainerWidth();
  const cols = colsForWidth(width);
  const full = cols === COLS;
  const layout = useMemo(
    () => responsiveLayout(widgets.map((w) => ({ i: w.id, x: w.x, y: w.y, w: w.w, h: w.h, minW: 2, minH: MIN_H })), cols, width),
    [widgets, cols, width],
  );

  return (
    <div ref={containerRef} className={`h-full overflow-auto px-3 sm:px-5 ${kiosk ? 'pb-4 pt-12' : 'pb-28 pt-16'}`}>
      {widgets.length === 0 && <p className="mx-auto mt-24 max-w-md text-center text-sm text-hud-muted">{t('widgets.emptyDesktop')}</p>}
      {mounted && widgets.length > 0 && (
        <ReactGridLayout
          width={width} layout={layout}
          gridConfig={{ cols, rowHeight: ROW_HEIGHT, margin: [14, ROW_GAP], containerPadding: [0, 0] }}
          dragConfig={{ enabled: editing && full, handle: '.widget-drag', cancel: '.widget-nodrag' }}
          resizeConfig={{ enabled: editing && full }}
          // Grille amputée d'un widget masqué : le compactage ne doit pas réécrire la disposition enregistrée.
          onLayoutChange={(l) => { if (full && (editing || widgets.length === placed.length)) applyLayout(l); }}
        >
          {widgets.map((w) => <div key={w.id}><ModuleWidgetWrapper entry={w} editing={editing} /></div>)}
        </ReactGridLayout>
      )}
      {editing && <AddWidget />}
    </div>
  );
}

function AddWidget() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="fixed bottom-24 right-6 z-[6000] xl:bottom-3">
        <Button variant="primary" onClick={() => setOpen(true)} className="shadow-hud-glow"><Icon name="plus" size={16} />{t('widgets.add')}</Button>
      </div>
      {open && <AddWidgetDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function AddWidgetDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const add = useDesktop((s) => s.add);
  const { data: modules = [] } = useModules();
  const { i18n } = useTranslation();
  const label = (m: { id: string; manifest?: { name?: string } | null }) => tm(m.id, m.manifest?.name, m.id);
  const candidates = modules.filter((m) => m.status === 'loaded' && !m.hidden && registry.get(m.id)?.Widget)
    .sort((a, b) => label(a).localeCompare(label(b), i18n.language, { sensitivity: 'base' }));
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? candidates.filter((m) => label(m).toLowerCase().includes(q) || m.id.toLowerCase().includes(q)) : candidates;
  const [picked, setModuleId] = useState('');
  const moduleId = shown.some((m) => m.id === picked) ? picked : shown[0]?.id ?? '';
  const [mode, setMode] = useState<'single' | 'aggregate' | 'multi'>('single');
  const [instanceId, setInstanceId] = useState<string>();
  const [displayMode, setDisplayMode] = useState<DisplayMode>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [variantId, setVariantId] = useState('');
  const { data: instances = [] } = useInstances(moduleId || undefined);
  const mod = candidates.find((m) => m.id === moduleId);
  const variants = mod?.manifest?.ui?.widget?.variants ?? [];
  const variant = variants.find((v) => v.id === variantId);
  // Chaque modèle déclare sa propre vue agrégée ; le standard suit le manifeste.
  const canAggregate = (variant ? variant.supportsAggregate : mod?.manifest?.ui?.widget?.supportsAggregate) === true;
  const canMulti = instances.length > 1;
  const effectiveInstance = instanceId ?? instances[0]?.id;
  const effectiveDisplay: DisplayMode = displayMode ?? mod?.manifest?.ui?.widget?.defaultMultiInstanceMode ?? 'auto';
  const included = instances.filter((i) => !excluded.includes(i.id)).map((i) => i.id);
  const valid = !!mod && (mode === 'aggregate' ? canAggregate : mode === 'multi' ? canMulti && included.length > 0 : !!effectiveInstance);

  return (
    <Modal title={t('widgets.addTitle')} onClose={onClose}>
      {candidates.length === 0 ? <p className="text-sm text-hud-muted">{t('widgets.noModules')}</p> : (
        <form className="flex flex-col gap-3" onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          const chosen = { variant: variant?.id, size: variant?.defaultSize };
          if (mode === 'multi') {
            add({
              moduleId, mode: 'single', displayMode: effectiveDisplay, ...chosen,
              includedInstanceIds: included.length === instances.length ? undefined : included,
            });
          } else if (mode === 'aggregate') add({ moduleId, mode, ...chosen });
          else add({ moduleId, mode, instanceId: effectiveInstance, targetInstanceId: effectiveInstance, displayMode: 'single', ...chosen });
          onClose();
        }}>
          <label className="flex flex-col gap-1">
            <span className="hud-label">{t('widgets.module')}</span>
            <input type="search" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('widgets.searchModule')} aria-label={t('widgets.searchModule')} />
            <select className={inputClass} value={moduleId} aria-label={t('widgets.module')} onChange={(e) => { setModuleId(e.target.value); setInstanceId(undefined); setDisplayMode(undefined); setExcluded([]); setMode('single'); setVariantId(''); }}>
              {shown.map((m) => <option key={m.id} value={m.id}>{label(m)}</option>)}
              {!shown.length && <option value="">{t('widgets.noModuleMatch')}</option>}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="hud-label">{t('widgets.instance')}</span>
            <select className={inputClass} value={mode === 'aggregate' ? '__all' : mode === 'multi' ? '__multi' : effectiveInstance ?? ''} aria-label={t('widgets.instance')}
              onChange={(e) => { if (e.target.value === '__all') setMode('aggregate'); else if (e.target.value === '__multi') setMode('multi'); else { setMode('single'); setInstanceId(e.target.value); } }}>
              {instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              {canMulti && <option value="__multi">{t('widgets.multiInstances')}</option>}
              {canAggregate && <option value="__all">{t('widgets.allInstances')}</option>}
              {!instances.length && !canAggregate && <option value="">{t('widgets.noInstance')}</option>}
            </select>
          </label>
          {variants.length > 0 && (
            <label className="flex flex-col gap-1">
              <span className="hud-label">{t('widgets.variant')}</span>
              <select className={inputClass} value={variant?.id ?? ''} aria-label={t('widgets.variant')}
                onChange={(e) => {
                  setVariantId(e.target.value);
                  const keeps = e.target.value ? variants.find((v) => v.id === e.target.value)?.supportsAggregate : mod?.manifest?.ui?.widget?.supportsAggregate;
                  if (mode === 'aggregate' && !keeps) setMode(canMulti ? 'multi' : 'single');
                }}>
                <option value="">{t('widgets.variantDefault')}</option>
                {variants.map((v) => <option key={v.id} value={v.id}>{tm(moduleId, `widgetVariants.${v.id}`, v.id)}</option>)}
              </select>
            </label>
          )}
          {mode === 'multi' && (
            <>
              <label className="flex flex-col gap-1">
                <span className="hud-label">{t('widgets.displayMode')}</span>
                <select className={inputClass} value={effectiveDisplay} onChange={(e) => setDisplayMode(e.target.value as DisplayMode)}>
                  {DISPLAY_MODES.filter((m) => m !== 'single').map((m) => <option key={m} value={m}>{t(`widgets.modes.${m}`)}</option>)}
                </select>
              </label>
              <fieldset className="flex flex-col gap-1">
                <legend className="hud-label mb-1">{t('widgets.includedInstances')}</legend>
                {instances.map((i) => (
                  <label key={i.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!excluded.includes(i.id)} onChange={(e) => setExcluded((x) => (e.target.checked ? x.filter((id) => id !== i.id) : [...x, i.id]))} />
                    {i.name}
                  </label>
                ))}
              </fieldset>
            </>
          )}
          <div className="mt-1 flex justify-end gap-2">
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!valid}>{t('widgets.create')}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export { InstancePicker };
