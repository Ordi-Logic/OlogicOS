import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { fmtBytes, fmtUptime, MODULE, useSnapshot } from './useTruenas';
import Pools from './tabs/Pools';
import Disks from './tabs/Disks';
import Snapshots from './tabs/Snapshots';
import Services from './tabs/Services';
import Alerts from './tabs/Alerts';

const TABS = ['pools', 'disks', 'snapshots', 'services', 'alerts'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:truenas');
  const { snapshot, error, status, lastEventAt, refresh, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('pools');
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const sys = snapshot?.system; const mem = snapshot?.memory; const al = snapshot?.alertCounts;
  const badge = 'rounded border border-hud-border px-2 py-0.5 text-xs';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusDot status={status} />
        {sys?.version && <span className={badge} data-testid="truenas-version">{t(`flavor.${sys.flavor}`)} · {sys.version}</span>}
        {sys && <span className={badge}>{t('badge.uptime', { value: fmtUptime(sys.uptimeSec) })}</span>}
        {mem && (mem.used !== null && mem.total !== null
          ? <span className={badge}>{t('badge.ram', { used: fmtBytes(mem.used, i18n.language), total: fmtBytes(mem.total, i18n.language) })}</span>
          : mem.total !== null && <span className={badge}>{t('badge.ramTotal', { total: fmtBytes(mem.total, i18n.language) })}</span>)}
        {mem?.arc != null && <span className={badge}>{t('badge.arc', { value: fmtBytes(mem.arc, i18n.language) })}</span>}
        {al && <span className={`${badge} ${al.critical ? 'border-hud-danger text-hud-danger' : al.total ? 'border-hud-warn text-hud-warn' : 'text-hud-muted'}`} data-testid="truenas-alert-count">{t('badge.alerts', { count: al.total })}</span>}
        <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`}>{live ? t('live.on') : t('live.off')}</span>
        <span className="ml-auto"><Button onClick={() => void refresh()}>{t('refresh')}</Button></span>
        <span className="w-full text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{t(`errors.${snapshot.error}`, { defaultValue: snapshot.error })}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`tn-tab-${k}`} aria-selected={tab === k} aria-controls="tn-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="tn-panel" role="tabpanel" aria-labelledby={`tn-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {!snapshot?.system ? <p className="text-sm text-hud-muted">{snapshot?.error ? '' : t('loading')}</p>
          : tab === 'pools' ? <Pools instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={() => void reload()} />
          : tab === 'disks' ? <Disks disks={snapshot.disks} />
          : tab === 'snapshots' ? <Snapshots instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={() => void reload()} />
          : tab === 'services' ? <Services instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={() => void reload()} />
          : <Alerts instanceId={instanceId} alerts={snapshot.alerts} canAct={canAct} onChanged={() => void reload()} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:truenas');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId={MODULE} value={current} onChange={setId} /></div>
      </div>
      {current ? <One key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
