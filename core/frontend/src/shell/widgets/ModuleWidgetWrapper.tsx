import { Suspense, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { StaleIndicator, StaleZone } from '../../components/StaleZone';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { IconButton, StatusDot } from '../../components/ui';
import { useInstances, useModules } from '../../sdk/data';
import { getModuleUi } from '../../registry';
import { tm } from '../../i18n';
import { DEFAULT_INTERVAL_SEC, ROW_SCALE, useDesktop } from '../../store/desktop';
import { useWindows } from '../../store/windows';
import { type DisplayMode, type Instance, type WidgetEntry, type WidgetProps } from '../../types';
import { CarouselDots } from './CarouselDots';
import { resolveColumns, resolveDisplayMode } from './resolveMode';
import { useCarousel } from './useCarousel';
import { useInstanceAlerts, type AlertLevel } from './useInstanceAlerts';
import { WidgetSettingsDialog } from './WidgetSettingsDialog';
import { ErrorDetails } from '../../components/ErrorDetails';

const SWIPE_PX = 40;
const WHEEL_COOLDOWN_MS = 450;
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

/** Rend le Widget du module pour une instance, isolé par ErrorBoundary + Suspense. */
function InstanceBody({ Widget, entry, instanceId, variant, compact }: { Widget: WidgetComponent; entry: WidgetEntry; instanceId: string; variant?: string; compact?: boolean }) {
  const { t } = useTranslation();
  return (
    <ErrorBoundary resetKey={`${entry.id}:${instanceId}:${variant ?? ''}`} moduleId={entry.moduleId} fallback={(err) => <div role="alert" className="text-sm text-hud-danger">{t('widgets.loadError')}<ErrorDetails error={err} /></div>}>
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
  const variant = variants.find((v) => v.id === entry.variant && (!aggregate || v.supportsAggregate));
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
  const [settings, setSettings] = useState(false);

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
      <ErrorBoundary resetKey={`${entry.id}:${variant?.id ?? ''}`} moduleId={entry.moduleId} fallback={(err) => <div role="alert" className="text-sm text-hud-danger">{t('widgets.loadError')}<ErrorDetails error={err} /></div>}>
        <Suspense fallback={<p className="text-sm text-hud-muted">{t('common.loading')}</p>}>
          <Widget mode="aggregate" instanceIds={pool.map((i) => i.id)} variant={variant?.id} />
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
  const showInstance = !aggregate && effective === 'single' && displayMode === 'single' && instances.length > 1;
  const showVariants = !!Widget && variants.length > 0;
  const hasSettings = effective === 'carousel' || showInstance || canChoose || showColumns || showControls || showVariants;
  // Un widget agrégé passe en multi-instances « auto » si le modèle choisi (standard compris) n'a pas de vue agrégée.
  const changeVariant = (id: string) => {
    const keeps = id ? variants.find((v) => v.id === id)?.supportsAggregate : widgetCfg?.supportsAggregate;
    update(entry.id, aggregate && !keeps ? { variant: id || undefined, mode: 'single', displayMode: 'auto' } : { variant: id || undefined });
  };

  return (
    <StaleZone>
    <article
      className="group hud-glass backdrop-blur-md hud-corners flex h-full flex-col overflow-hidden rounded-lg border border-hud-border shadow-hud-glow"
      data-testid={`widget-${entry.id}`} data-display={aggregate ? 'aggregate' : effective} aria-label={label}
      {...(effective === 'carousel' ? carousel.hoverProps : {})}
    >
      <header className={`widget-drag flex shrink-0 items-center gap-2 border-b border-hud-border px-3 py-1.5 ${editing ? 'cursor-move bg-hud-accent/10' : ''}`}>
        <Icon name={info?.manifest?.icon ?? ui?.manifest.icon} size={14} className="text-hud-primary" />
        <h3 className="hud-label !text-hud-primary min-w-0 flex-1 truncate">{moduleName}</h3>
        <StaleIndicator />
        <span className="flex min-w-0 max-w-[45%] shrink items-center gap-1.5 rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-text" data-testid="widget-badge">
          {shown && <StatusDot status={shown.status} label={false} />}
          <span className="truncate">{title}</span>
        </span>
        <div className="widget-nodrag flex shrink-0 items-center gap-1">
          {hasSettings && <IconButton icon="settings" label={`${t('widgets.settings')} — ${label}`} aria-haspopup="dialog" onClick={() => { carousel.hold(); setSettings(true); }} />}
          {shown && effective !== 'stacked' && ui?.Workspace && <IconButton icon="external" label={`${t('widgets.openWorkspace')} — ${shown.name}`} onClick={() => { carousel.hold(); openWs(shown.id); }} />}
          {editing && <IconButton icon="x" label={`${t('widgets.remove')} — ${label}`} className="hover:!text-hud-danger" onClick={() => remove(entry.id)} />}
        </div>
      </header>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-auto p-3" data-cols={aggregate ? columns : undefined} {...(effective === 'stacked' ? { style: { scrollBehavior: 'smooth' } } : {})}>
        {body}
      </div>
      {effective === 'carousel' && pool.length > 1 && (
        <div onWheel={(e) => { if (Date.now() - lastWheel.current < WHEEL_COOLDOWN_MS) return; lastWheel.current = Date.now(); carousel.hold(); if (e.deltaY > 0) carousel.next(); else carousel.prev(); }}>
          <CarouselDots
            items={pool.map((i) => ({ id: i.id, name: i.name, alert: alerts.get(i.id) }))}
            index={carousel.index} onSelect={(i) => { carousel.hold(); carousel.goTo(i); }}
            running={carousel.running} autoPlay={autoPlay} intervalSec={intervalSec}
            onPrev={() => { carousel.hold(); carousel.prev(); }} onNext={() => { carousel.hold(); carousel.next(); }}
            onToggle={() => update(entry.id, { carouselAutoPlay: !autoPlay })}
          />
        </div>
      )}
    </article>
    {/* Hors du cadre : les événements de la fenêtre ne déclenchent ni le glisser ni le carrousel. */}
    {settings && hasSettings && (
      <WidgetSettingsDialog
        moduleId={entry.moduleId} title={moduleName} onPatch={(patch) => update(entry.id, patch)} onClose={() => setSettings(false)}
        instance={showInstance ? { options: instances, value: shown?.id ?? '' } : undefined}
        displayMode={showControls ? displayMode : undefined}
        variant={showVariants ? { options: variants, value: variant?.id ?? '', onChange: changeVariant } : undefined}
        columns={showColumns ? { value: entry.columns, max: maxColumns } : undefined}
        carousel={effective === 'carousel' ? { autoPlay, intervalSec } : undefined}
        chooser={canChoose ? { instances: enabledInstances, selected: pool.map((i) => i.id) } : undefined}
      />
    )}
    </StaleZone>
  );
}
