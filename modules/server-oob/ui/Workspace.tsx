import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { fmtC, fmtRpm, fmtW, healthText, powerText, useAllSnapshots, useSnapshot, consolidate } from './useServerOob';
import QuickActions from './components/QuickActions';
import Overview from './tabs/Overview';
import Thermal from './tabs/Thermal';
import Inventory from './tabs/Inventory';
import Sel from './tabs/Sel';

const TABS = ['overview', 'thermal', 'inventory', 'sel'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:server-oob');
  const { snapshot, samples, error, status, refresh, lastEventAt, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('overview');
  const [busy, setBusy] = useState(false);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const header = (
    <div className="flex flex-wrap items-center gap-3">
      <StatusDot status={status} />
      <span className={`rounded border border-hud-border px-2 py-0.5 text-xs ${powerText(snapshot?.powerState)}`} data-testid="oob-power-badge">{snapshot?.powerState ? t(`power.${snapshot.powerState}`, { defaultValue: snapshot.powerState }) : '—'}</span>
      <span className={`text-xs ${healthText(snapshot?.health ?? null)}`}>{snapshot?.health ? t(`health.${snapshot.health}`) : ''}</span>
      <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`} data-testid="oob-live">{live ? t('live.on') : t('live.off')}</span>
      <span className="text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
      {canAct && <QuickActions instanceId={instanceId} snapshot={snapshot} onChanged={() => void refresh()} />}
      <Button disabled={busy || !canAct} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
      {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
    </div>
  );
  if (!snapshot?.identity) return <div className="flex flex-col gap-3">{header}<p className="text-sm text-hud-muted">{snapshot?.error ? t(`errors.${snapshot.error}`, { defaultValue: snapshot.error }) : t('loading')}</p></div>;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {header}
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`oob-tab-${k}`} aria-selected={tab === k} aria-controls="oob-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="oob-panel" role="tabpanel" aria-labelledby={`oob-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'overview' ? <Overview snapshot={snapshot} samples={samples} />
          : tab === 'thermal' ? <Thermal snapshot={snapshot} instanceId={instanceId} canAct={canAct} onChanged={() => void reload()} />
          : tab === 'inventory' ? <Inventory snapshot={snapshot} />
          : <Sel instanceId={instanceId} canAct={canAct} />}
      </div>
    </div>
  );
}

/** Grille comparative « Tous les serveurs ». */
function All({ instances, onOpen }: { instances: { id: string; name: string }[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation('mod:server-oob');
  const rows = useAllSnapshots(instances);
  const sum = useMemo(() => consolidate(rows), [rows]);
  return (
    <div className="flex flex-col gap-3" data-testid="oob-all">
      <p className="text-xs text-hud-muted">{t('all.summary', { count: instances.length, watts: Math.round(sum.watts ?? 0) })}</p>
      <HudPanel>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-hud-muted"><th className="px-3 py-1.5">{t('table.server')}</th><th>{t('table.power')}</th><th>{t('table.health')}</th><th>{t('table.watts')}</th><th>{t('table.maxTemp')}</th><th>{t('table.rpm')}</th><th>{t('table.status')}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-hud-border/50" data-testid="oob-all-row">
                <td className="px-3 py-1.5"><button type="button" className="text-hud-primary hover:underline" onClick={() => onOpen(r.id)}>{r.name}</button></td>
                <td className={powerText(r.snapshot?.powerState)}>{r.snapshot?.powerState ? t(`power.${r.snapshot.powerState}`, { defaultValue: r.snapshot.powerState }) : '—'}</td>
                <td className={healthText(r.snapshot?.health ?? null)}>{r.snapshot?.health ? t(`health.${r.snapshot.health}`) : '—'}</td>
                <td className="tabular-nums">{fmtW(r.snapshot?.totals.watts, t)}</td><td className="tabular-nums">{fmtC(r.snapshot?.totals.maxTempC, t)}</td><td className="tabular-nums">{fmtRpm(r.snapshot?.totals.avgRpm, t)}</td>
                <td><StatusDot status={r.snapshot?.status ?? 'unknown'} /></td>
              </tr>))}
          </tbody>
        </table>
      </HudPanel>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:server-oob');
  const { data = [] } = useInstances('server-oob');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [all, setAll] = useState(false);
  const current = id ?? data[0]?.id;
  const enabled = data.filter((i) => i.enabled).map((i) => ({ id: i.id, name: i.name }));
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="server-oob" value={all ? undefined : current} allowAll onChange={(v) => { setAll(!v); setId(v); }} /></div>
      </div>
      {all && data.length > 0 ? <All key="all" instances={enabled} onOpen={(i) => { setAll(false); setId(i); }} />
        : current ? <One key={current} instanceId={current} />
        : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
