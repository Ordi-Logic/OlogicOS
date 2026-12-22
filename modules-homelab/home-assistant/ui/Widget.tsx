import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE, connClass, fmtValue, fmtWatts, useHA, useUpdates, watts, type Entity } from './useHomeAssistant';
import EntityTile from './components/EntityTile';

const MAX_TILES = 6;
const MAX_TILES_COMPACT = 4;

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const ha = useHA(instanceId);
  const updates = useUpdates(instanceId);
  const openWorkspace = useOpenWorkspace();
  const conn = ha.connection;
  const pins = ha.state?.pinned ?? [];
  const entities = pins.flatMap((p) => (p.entity ? [{ pin: p, entity: ha.view(p.entity, ha.loadedAt) }] : []));

  // Indicateurs clés : puissance totale des capteurs épinglés (rack-power / power) et première température épinglée.
  const powers = entities.map((x) => watts(x.entity)).filter((w): w is number => w !== null);
  const total = powers.length ? powers.reduce((a, b) => a + b, 0) : null;
  const temp = entities.find((x) => x.entity.domain === 'sensor' && x.entity.attributes.device_class === 'temperature')?.entity
    ?? entities.find((x) => x.entity.domain === 'climate')?.entity;
  const tempText = (e: Entity) => (e.domain === 'climate' && typeof e.attributes.current_temperature === 'number'
    ? `${e.attributes.current_temperature.toLocaleString(i18n.language)} ${t('hvac.current').toLowerCase()}` : fmtValue(t, e, i18n.language));

  const max = compact ? MAX_TILES_COMPACT : MAX_TILES;
  const shown = entities.slice(0, max);
  const state = conn?.state ?? 'idle';

  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="ha-widget">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="truncate text-left text-sm font-medium hover:text-hud-primary" aria-label={t('widget.open')} onClick={() => openWorkspace(MODULE, { instanceId })}>{inst?.name ?? '—'}</button>
        <span className="flex items-center gap-2">
          {updates.count > 0 && <button type="button" className="rounded border border-hud-warn px-1 text-xs text-hud-warn" data-testid="ha-updates-pill" onClick={() => openWorkspace(MODULE, { instanceId })}>{t('widget.updates', { count: updates.count })}</button>}
          <span className={`text-xs ${connClass[state]}`} role="status" data-testid="ha-conn"><span aria-hidden="true">{state === 'live' ? '● ' : '○ '}</span>{t(`connection.${state}`)}</span>
          {inst && <StatusDot status={inst.status} label={false} />}
        </span>
      </div>
      {(total !== null || temp) && (
        <dl className="flex gap-4 text-sm">
          {total !== null && <div><dt className="hud-label">{t('widget.power')}</dt><dd className="tabular-nums text-hud-primary" data-testid="ha-kpi-power">{fmtWatts(total, i18n.language)}</dd></div>}
          {temp && <div><dt className="hud-label">{t('widget.temperature')}</dt><dd className="tabular-nums text-hud-primary" data-testid="ha-kpi-temp">{tempText(temp)}</dd></div>}
        </dl>
      )}
      {ha.error && !ha.state ? <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>
        : !ha.state ? <p className="text-sm text-hud-muted">{t('loading')}</p>
        : shown.length === 0 ? <p className="text-sm text-hud-muted">{t('widget.noPinned')}</p>
        : (
          <div className={`grid min-h-0 flex-1 auto-rows-min gap-1.5 overflow-auto ${compact ? 'grid-cols-2' : 'grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]'}`}>
            {shown.map(({ pin, entity }) => <EntityTile key={pin.entityId} entity={entity} label={pin.label} compact canAct={ha.canAct && state === 'live'} busy={ha.busy[pin.entityId]} onAct={ha.act} />)}
          </div>
        )}
      {entities.length > max && <p className="text-xs text-hud-muted">{t('widget.more', { count: entities.length - max })}</p>}
      {state !== 'live' && state !== 'idle' && ha.state && <p className="text-xs text-hud-warn">{t('widget.offline')}</p>}
      {ha.actionError && <p role="alert" className="text-xs text-hud-danger">{t(`errors.${ha.actionError}`, { defaultValue: t('errors.error') })}</p>}
    </div>
  );
}

export default function Widget({ instanceId, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:home-assistant');
  // Le module ne déclare pas `supportsAggregate` : le cœur fournit toujours une instance unique.
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} compact={compact} /> : <p className="p-3 text-sm text-hud-muted">{t('widget.aggregate')}</p>;
}
