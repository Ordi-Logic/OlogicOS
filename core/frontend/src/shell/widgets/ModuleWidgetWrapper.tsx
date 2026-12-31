import { Suspense, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { StaleIndicator, StaleZone } from '../../components/StaleZone';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { Button, IconButton, StatusDot } from '../../components/ui';
import { useInstances, useModules } from '../../sdk/data';
import { getModuleUi } from '../../registry';
import { tm } from '../../i18n';
import { DEFAULT_INTERVAL_SEC, INTERVALS_SEC, ROW_SCALE, useDesktop } from '../../store/desktop';
import { useWindows } from '../../store/windows';
import { useIsPocket } from '../pocket/context';
import { DISPLAY_MODES, type DisplayMode, type Instance, type WidgetEntry, type WidgetProps } from '../../types';
import { CarouselDots } from './CarouselDots';
import { MAX_COLUMNS, resolveColumns, resolveDisplayMode } from './resolveMode';
import { useCarousel } from './useCarousel';
import { useInstanceAlerts, type AlertLevel } from './useInstanceAlerts';

const SWIPE_PX = 40;
const WHEEL_COOLDOWN_MS = 450;
const smallSelect = 'widget-nodrag max-w-[9rem] rounded border border-hud-border bg-hud-bg/40 px-1 py-0.5 text-xs text-hud-text focus:border-hud-accent';
const ALERT_BORDER: Record<AlertLevel, string> = { error: 'border-l-2 border-l-hud-danger', warning: 'border-l-2 border-l-hud-warn' };

type WidgetComponent = ComponentType<WidgetProps>;

/** Largeur de contenu d'un élément, suivie en continu (0 tant qu'elle est inconnue). */
function useElementWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => { const e = entries[0]; if (e) setWidth(Math.round(e.contentRect.width)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Choix des instances affichées. `onChange(undefined)` = toutes, y compris celles ajoutées plus tard. */
function InstanceChooser({ instances, selected, onChange, onClose }: { instances: Instance[]; selected: string[]; onChange: (ids: string[] | undefined) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const set = (ids: string[]) => onChange(instances.every((i) => ids.includes(i.id)) ? undefined : ids);
  return (
    <fieldset className="widget-nodrag flex flex-col gap-1" data-testid="widget-instance-chooser" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <legend className="hud-label mb-2">{t('widgets.includedInstances')}</legend>
      {instances.map((i) => {
        const checked = selected.includes(i.id);
        return (
          <div key={i.id} className="group/row flex items-center gap-2 rounded px-1 hover:bg-hud-accent/10">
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
      <div className="mt-2 flex justify-end gap-2">
        <Button onClick={() => onChange(undefined)}>{t('widgets.showAll')}</Button>
        <Button variant="primary" onClick={onClose}>{t('widgets.done')}</Button>
      </div>
    </fieldset>
  );
}

/** Rend le Widget du module pour une instance, isolé par ErrorBoundary + Suspense. */
function InstanceBody({ Widget, entry, instanceId, variant, compact }: { Widget: WidgetComponent; entry: WidgetEntry; instanceId: string; variant?: string; compact?: boolean }) {
  const { t } = useTranslation();
  return (
    <ErrorBoundary resetKey={`${entry.id}:${instanceId}:${variant ?? ''}`} moduleId={entry.moduleId} fallback={(err) => <div role="alert" className="text-sm text-hud-danger">{t('widgets.loadError')}<p className="text-xs text-hud-muted">{err.message}</p></div>}>
      <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}>
        <Widget mode="single" instanceId={instanceId} compact={compact} variant={variant} />
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * Cadre universel d'un widget épinglé : en-tête HUD, choix du mode d'affichage multi-instances
 * (unique / liste / carrousel / auto) et rendu du `Widget` du module, qui ne reçoit qu'un `instanceId`.
 * `mode: 'aggregate'` reste délégué au module (`instanceIds`).
 */
export function ModuleWidgetWrapper({ entry, editing }: { entry: WidgetEntry; editing: boolean }) {
  const { t } = useTranslation();
  const remove = useDesktop((s) => s.remove);
  const update = useDesktop((s) => s.updateWidget);
  const openWindow = useWindows((s) => s.open);
  const { data: modules } = useModules();
  const { data: instances = [], isSuccess } = useInstances(entry.moduleId);
  const info = modules?.find((m) => m.id === entry.moduleId);
  const ui = getModuleUi(entry.moduleId);
  const Widget = ui?.Widget as WidgetComponent | undefined;
  const widgetCfg = (info?.manifest ?? ui?.manifest)?.ui?.widget;
  const moduleName = tm(entry.moduleId, info?.manifest?.name ?? ui?.manifest.name, entry.moduleId);
  const aggregate = entry.mode === 'aggregate';
  // Modèle retiré du manifeste (ou module changé) : retour au standard sans toucher à l'entrée enregistrée.
  const variants = widgetCfg?.variants ?? [];
  const variant = aggregate ? undefined : variants.find((v) => v.id === entry.variant);
  const displayMode: DisplayMode = entry.displayMode ?? 'single';
  const target = entry.targetInstanceId ?? entry.instanceId;
  const autoPlay = entry.carouselAutoPlay ?? true;
  const intervalSec = entry.carouselIntervalSec ?? DEFAULT_INTERVAL_SEC;

  const pool = useMemo(() => {
    const enabled = instances.filter((i) => i.enabled);
    const inc = entry.includedInstanceIds;
    return inc?.length ? enabled.filter((i) => inc.includes(i.id)) : enabled;
  }, [instances, entry.includedInstanceIds]);

  const [bodyRef, bodyWidth] = useElementWidth();
  const columns = resolveColumns({ width: bodyWidth, count: pool.length, wanted: entry.columns });
  const maxColumns = resolveColumns({ width: bodyWidth, count: pool.length });
  const [choosing, setChoosing] = useState(false);

  const effective = aggregate ? 'single' : resolveDisplayMode({ displayMode, count: pool.length, h: entry.h / ROW_SCALE, minStackedHeight: variant?.minStackedHeight ?? widgetCfg?.minStackedHeight, columns });
  const alerts = useInstanceAlerts(entry.moduleId, instances);
  const carousel = useCarousel({ count: effective === 'carousel' ? pool.length : 0, autoPlay, intervalSec });

  // Mise en avant (optionnelle) : saute sur une instance qui vient de passer en alerte.
  const carouselRef = useRef(carousel); carouselRef.current = carousel;
  const seenAlerts = useRef(new Set<string>());
  useEffect(() => {
    const now = new Set(alerts.keys());
    if (entry.focusOnAlert && effective === 'carousel') {
      for (const id of now) {
        if (seenAlerts.current.has(id)) continue;
        const i = pool.findIndex((p) => p.id === id);
        if (i >= 0) { carouselRef.current.goTo(i); carouselRef.current.hold(); break; }
      }
    }
    seenAlerts.current = now;
  }, [alerts, entry.focusOnAlert, effective, pool]);

  // Instance affichée (modes unique / carrousel).
  let shown: Instance | undefined;
  if (effective === 'carousel') shown = pool[carousel.index];
  else if (effective === 'single') shown = displayMode === 'single' || aggregate ? instances.find((i) => i.id === target) : pool[0];
  const title = aggregate ? t('widgets.allInstances') : effective === 'stacked' ? t('widgets.instanceCount', { count: pool.length }) : shown?.name ?? '…';
  const label = `${moduleName} · ${title}`;
  const openWs = (instanceId?: string) => openWindow({ appId: 'workspace', moduleId: entry.moduleId, instanceId });

  const pointer = useRef<{ x: number; y: number } | null>(null);
  const lastWheel = useRef(0);

  let body: ReactNode;
  if (!Widget || (info && info.status !== 'loaded')) body = <p className="text-sm text-hud-muted">{t('widgets.moduleUnavailable')}</p>;
  else if (aggregate) {
    body = (
      <ErrorBoundary resetKey={entry.id} moduleId={entry.moduleId} fallback={(err) => <div role="alert" className="text-sm text-hud-danger">{t('widgets.loadError')}<p className="text-xs text-hud-muted">{err.message}</p></div>}>
        <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}>
          <Widget mode="aggregate" instanceIds={pool.map((i) => i.id)} />
        </Suspense>
      </ErrorBoundary>
    );
  } else if (effective === 'single') {
    if (shown) body = <InstanceBody Widget={Widget} entry={entry} instanceId={shown.id} variant={variant?.id} />;
    else if (isSuccess) body = <p className="text-sm text-hud-muted">{t(instances.length && displayMode !== 'single' ? 'widgets.noActiveInstance' : 'widgets.instanceGone')}</p>;
  } else if (effective === 'stacked') {
    body = (
      <ul className="grid items-start gap-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-testid="widget-stacked">
        {pool.map((i) => (
          <li key={i.id} className={`flex flex-col gap-1.5 rounded-md border border-hud-border/60 p-2 ${alerts.has(i.id) ? ALERT_BORDER[alerts.get(i.id)!] : ''}`}>
            <div className="flex items-center gap-2">
              <span className="hud-label min-w-0 flex-1 truncate">{i.name}</span>
              <StatusDot status={i.status} label={false} />
              {ui?.Workspace && <IconButton icon="external" label={`${t('widgets.openWorkspace')} — ${i.name}`} className="widget-nodrag" onClick={() => openWs(i.id)} />}
            </div>
            <InstanceBody Widget={Widget} entry={entry} instanceId={i.id} variant={variant?.id} compact />
          </li>
        ))}
      </ul>
    );
  } else if (shown) {
    body = (
      <div
        key={shown.id} className="hud-slide h-full" data-testid="widget-slide" style={{ ['--hud-slide-dir' as string]: carousel.dir }}
        onPointerDown={(e) => { pointer.current = { x: e.clientX, y: e.clientY }; }}
        onPointerUp={(e) => {
          const p = pointer.current; pointer.current = null;
          if (!p) return;
          const dx = e.clientX - p.x, dy = e.clientY - p.y;
          if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > 2 * Math.abs(dy)) { carousel.hold(); if (dx < 0) carousel.next(); else carousel.prev(); }
        }}
        onPointerCancel={() => { pointer.current = null; }}
        onWheel={(e) => { // défilement horizontal (trackpad) ; le défilement vertical reste celui du contenu
          if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 30 || Date.now() - lastWheel.current < WHEEL_COOLDOWN_MS) return;
          lastWheel.current = Date.now(); carousel.hold();
          if (e.deltaX > 0) carousel.next(); else carousel.prev();
        }}
      >
        <InstanceBody Widget={Widget} entry={entry} instanceId={shown.id} variant={variant?.id} />
      </div>
    );
  }

  const showControls = !aggregate && !!Widget && instances.length > 1;
  const enabledInstances = instances.filter((i) => i.enabled);
  const canChoose = !!Widget && (aggregate || displayMode !== 'single') && enabledInstances.length > 1;
  const showColumns = !!Widget && (aggregate || effective === 'stacked') && maxColumns > 1;
  // Sur mobile (pas de survol) les contrôles sont toujours visibles, sur une 2e ligne pour laisser la place au titre.
  const pocket = useIsPocket();
  const hasSettings = effective === 'carousel' || (!aggregate && effective === 'single' && displayMode === 'single' && instances.length > 1) || canChoose || showColumns || showControls || variants.length > 0 || editing;
  // Un modèle autre que standard est mono-instance : un widget agrégé passe alors en multi-instances « auto ».
  const changeVariant = (id: string) => update(entry.id, id && aggregate ? { variant: id, mode: 'single', displayMode: 'auto' } : { variant: id || undefined });
  const openButton = shown && effective !== 'stacked' && ui?.Workspace ? <IconButton icon="external" label={`${t('widgets.openWorkspace')} — ${shown.name}`} className="widget-nodrag" onClick={() => { carousel.hold(); openWs(shown.id); }} /> : null;
  const controlsClass = pocket
    ? 'widget-nodrag order-last flex basis-full flex-wrap items-center justify-end gap-1'
    : `widget-nodrag flex items-center gap-1 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${editing ? 'opacity-100' : 'opacity-0'}`;


  return (
    <StaleZone>
    <article
      className="group hud-glass backdrop-blur-md hud-corners flex h-full flex-col overflow-hidden rounded-lg border border-hud-border shadow-hud-glow"
      data-testid={`widget-${entry.id}`} data-display={aggregate ? 'aggregate' : effective} aria-label={label}
      {...(effective === 'carousel' ? carousel.hoverProps : {})}
    >
      <header className={`widget-drag flex shrink-0 ${pocket ? 'flex-wrap ' : ''}items-center gap-2 border-b border-hud-border px-3 py-1.5 ${editing ? 'cursor-move bg-hud-accent/10' : ''}`}>
        <Icon name={info?.manifest?.icon ?? ui?.manifest.icon} size={14} className="text-hud-primary" />
        <h3 className="hud-label !text-hud-primary min-w-0 flex-1 truncate">{moduleName}</h3>
        <StaleIndicator />
        <span className="flex min-w-0 shrink items-center gap-1.5 rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-text" data-testid="widget-badge">
          {shown && <StatusDot status={shown.status} label={false} />}
          <span className="truncate">{title}</span>
        </span>
        {pocket && openButton}
        {(!pocket || hasSettings) && <div className={controlsClass}>
          {effective === 'carousel' && (
            <>
              <IconButton icon="chevronLeft" label={t('widgets.prev')} onClick={() => { carousel.hold(); carousel.prev(); }} />
              <IconButton icon={autoPlay ? 'pause' : 'play'} label={t(autoPlay ? 'widgets.pause' : 'widgets.play')} aria-pressed={autoPlay} onClick={() => update(entry.id, { carouselAutoPlay: !autoPlay })} />
              <IconButton icon="chevronRight" label={t('widgets.next')} onClick={() => { carousel.hold(); carousel.next(); }} />
              <select className={smallSelect} aria-label={t('widgets.interval')} value={intervalSec} onChange={(e) => update(entry.id, { carouselIntervalSec: Number(e.target.value) })}>
                {[...new Set<number>([...INTERVALS_SEC, intervalSec])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{t('widgets.seconds', { count: s })}</option>)}
              </select>
            </>
          )}
          {!aggregate && effective === 'single' && displayMode === 'single' && instances.length > 1 && (
            <select className={smallSelect} aria-label={t('widgets.instance')} value={shown?.id ?? ''} onChange={(e) => update(entry.id, { targetInstanceId: e.target.value })}>
              {!shown && <option value="">…</option>}
              {instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          )}
          {!!Widget && variants.length > 0 && (
            <select className={smallSelect} aria-label={t('widgets.variant')} value={variant?.id ?? ''} onChange={(e) => changeVariant(e.target.value)}>
              <option value="">{t('widgets.variantDefault')}</option>
              {variants.map((v) => <option key={v.id} value={v.id}>{tm(entry.moduleId, `widgetVariants.${v.id}`, v.id)}</option>)}
            </select>
          )}
          {canChoose && (
            <IconButton icon="layers" label={`${t('widgets.chooseInstances')} (${pool.length}/${enabledInstances.length})`} aria-expanded={choosing} onClick={() => { carousel.hold(); setChoosing((v) => !v); }} />
          )}
          {showColumns && (
            <select className={smallSelect} aria-label={t('widgets.columns')} value={entry.columns ?? ''} onChange={(e) => update(entry.id, { columns: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">{t('widgets.columnsAuto')}</option>
              {Array.from({ length: MAX_COLUMNS }, (_, n) => n + 1).filter((n) => n <= maxColumns || n === entry.columns).map((n) => <option key={n} value={n}>{t('widgets.columnCount', { count: n })}</option>)}
            </select>
          )}
          {showControls && (
            <select className={smallSelect} aria-label={t('widgets.displayMode')} value={displayMode} onChange={(e) => update(entry.id, { displayMode: e.target.value as DisplayMode })}>
              {DISPLAY_MODES.map((m) => <option key={m} value={m}>{t(`widgets.modes.${m}`)}</option>)}
            </select>
          )}
          {!pocket && openButton}
          {editing && <IconButton icon="x" label={`${t('widgets.remove')} — ${label}`} className="hover:!text-hud-danger" onClick={() => remove(entry.id)} />}
        </div>}
      </header>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-auto p-3" data-cols={aggregate ? columns : undefined} {...(effective === 'stacked' ? { style: { scrollBehavior: 'smooth' } } : {})}>
        {choosing && canChoose ? (
          <InstanceChooser instances={enabledInstances} selected={pool.map((i) => i.id)} onChange={(ids) => update(entry.id, { includedInstanceIds: ids })} onClose={() => setChoosing(false)} />
        ) : body}
      </div>
      {effective === 'carousel' && pool.length > 1 && !choosing && (
        <div onWheel={(e) => { if (Date.now() - lastWheel.current < WHEEL_COOLDOWN_MS) return; lastWheel.current = Date.now(); carousel.hold(); if (e.deltaY > 0) carousel.next(); else carousel.prev(); }}>
          <CarouselDots
            items={pool.map((i) => ({ id: i.id, name: i.name, alert: alerts.get(i.id) }))}
            index={carousel.index} onSelect={(i) => { carousel.hold(); carousel.goTo(i); }}
            running={carousel.running} autoPlay={autoPlay} intervalSec={intervalSec}
          />
        </div>
      )}
    </article>
    </StaleZone>
  );
}
