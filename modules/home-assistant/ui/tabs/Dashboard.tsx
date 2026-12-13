import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import { fmtValue, fmtWatts, nameOf, useEntities, watts, type Entity, type HA } from '../useHomeAssistant';
import EntityTile from '../components/EntityTile';
import HistoryChart from '../components/HistoryChart';

const POWER = new Set(['power', 'energy']);
const ENV = new Set(['temperature', 'humidity']);
const CONTROL_DOMAINS = ['switch', 'light', 'cover', 'climate'] as const;
const match = (e: Entity, q: string) => !q || `${e.entityId} ${nameOf(e)} ${e.area ?? ''}`.toLowerCase().includes(q.toLowerCase());

function SensorCard({ instanceId, e, chart }: { instanceId: string; e: Entity; chart: boolean }) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-hud-border bg-hud-surface p-3" data-testid="ha-sensor" data-entity={e.entityId}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-xs text-hud-muted" title={e.entityId}>{nameOf(e)}</span>
        <span className="text-lg font-medium tabular-nums text-hud-primary">{fmtValue(t, e, i18n.language)}</span>
      </div>
      {e.area && <span className="text-xs text-hud-muted">{e.area}</span>}
      {chart && <HistoryChart instanceId={instanceId} entityId={e.entityId} unit={e.attributes.unit_of_measurement} label={`${nameOf(e)} — ${t('dashboard.last24h')}`} />}
    </div>
  );
}

/** Tableau de bord : énergie (24 h), environnement, commandes rapides par pièce. */
export default function Dashboard({ instanceId, ha, q }: { instanceId: string; ha: HA; q: string }) {
  const { t, i18n } = useTranslation('mod:home-assistant');
  const sensors = useEntities(instanceId, { domain: 'sensor', limit: 200 }, ha.tick);
  const ctl = [useEntities(instanceId, { domain: 'switch', limit: 200 }, ha.tick), useEntities(instanceId, { domain: 'light', limit: 200 }, ha.tick),
    useEntities(instanceId, { domain: 'cover', limit: 200 }, ha.tick), useEntities(instanceId, { domain: 'climate', limit: 200 }, ha.tick)];
  const eff = (e: Entity, at: number) => ha.view(e, at);
  const all = (sensors.page?.items ?? []).map((e) => eff(e, sensors.loadedAt)).filter((e) => match(e, q));
  const power = all.filter((e) => POWER.has(String(e.attributes.device_class)));
  const env = all.filter((e) => ENV.has(String(e.attributes.device_class)));
  const pinned = (ha.state?.pinned ?? []).filter((p) => p.entity && match(p.entity, q));
  const pinnedWatts = (ha.state?.pinned ?? []).map((p) => (p.entity ? watts(eff(p.entity, ha.loadedAt)) : null)).filter((w): w is number => w !== null);
  const totalW = pinnedWatts.length ? pinnedWatts.reduce((a, b) => a + b, 0) : null;

  const controls = CONTROL_DOMAINS.flatMap((d, i) => (ctl[i].page?.items ?? []).map((e) => eff(e, ctl[i].loadedAt))).filter((e) => match(e, q));
  const byArea = new Map<string, Entity[]>();
  for (const e of controls) byArea.set(e.area ?? '', [...(byArea.get(e.area ?? '') ?? []), e]);
  const areas = [...byArea.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  const act = (e: Entity, s: string, d?: Record<string, unknown>) => ha.act(e, s, d);

  return (
    <div className="flex flex-col gap-4" data-testid="ha-dashboard">
      {pinned.length > 0 && (
        <HudPanel title={t('dashboard.pinned')}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
            {pinned.map((p) => <EntityTile key={p.entityId} entity={eff(p.entity as Entity, ha.loadedAt)} label={p.label} canAct={ha.canAct} busy={ha.busy[p.entityId]} onAct={act} />)}
          </div>
        </HudPanel>
      )}
      <HudPanel title={t('dashboard.energy')}>
        {totalW !== null && <p className="mb-2 text-sm" data-testid="ha-total-power"><span className="hud-label mr-2">{t('dashboard.totalPower')}</span><span className="text-lg tabular-nums text-hud-primary">{fmtWatts(totalW, i18n.language)}</span></p>}
        {power.length === 0 ? <p className="text-sm text-hud-muted">{t('dashboard.noEnergy')}</p>
          : <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2">{power.slice(0, 12).map((e) => <SensorCard key={e.entityId} instanceId={instanceId} e={e} chart />)}</div>}
      </HudPanel>
      <HudPanel title={t('dashboard.environment')}>
        {env.length === 0 ? <p className="text-sm text-hud-muted">{t('dashboard.noEnvironment')}</p>
          : <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">{env.slice(0, 24).map((e) => <SensorCard key={e.entityId} instanceId={instanceId} e={e} chart={false} />)}</div>}
      </HudPanel>
      <HudPanel title={t('dashboard.rooms')}>
        {areas.length === 0 ? <p className="text-sm text-hud-muted">{t('dashboard.noRooms')}</p> : areas.map((a) => (
          <section key={a || '_'} className="mb-3 last:mb-0" aria-label={a || t('dashboard.noArea')}>
            <h4 className="hud-label mb-1">{a || t('dashboard.noArea')}</h4>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
              {(byArea.get(a) ?? []).map((e) => <EntityTile key={e.entityId} entity={e} canAct={ha.canAct} busy={ha.busy[e.entityId]} onAct={act} />)}
            </div>
          </section>
        ))}
      </HudPanel>
    </div>
  );
}
