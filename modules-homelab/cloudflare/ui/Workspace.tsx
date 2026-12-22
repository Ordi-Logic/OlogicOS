import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { errText, fmtInt, MODULE, useSnapshot } from './useCloudflare';
import Zones from './tabs/Zones';
import Records from './tabs/Records';
import ZoneTools from './tabs/ZoneTools';
import Analytics from './tabs/Analytics';
import Tunnels from './tabs/Tunnels';
import Security from './tabs/Security';
import Ddns from './tabs/Ddns';

const TABS = ['zones', 'records', 'zone', 'analytics', 'tunnels', 'security', 'ddns'] as const;
type Tab = (typeof TABS)[number];
const ZONE_TABS = new Set<Tab>(['records', 'zone', 'analytics', 'security']);

function One({ instanceId, hasAccount }: { instanceId: string; hasAccount: boolean }) {
  const { t, i18n } = useTranslation('mod:cloudflare');
  const { snapshot, error, status, refresh } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('zones');
  const [zoneSel, setZoneSel] = useState<string | undefined>();
  const zone = zoneSel ?? snapshot?.zones[0]?.name;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className="text-sm" data-testid="cf-h-zones">{t('header.zones')} {snapshot ? `${snapshot.counts.activeZones}/${snapshot.counts.zones}` : '—'}</span>
        <span className="text-sm" data-testid="cf-h-records">{t('header.records')} {fmtInt(snapshot?.counts.records, i18n.language)}</span>
        {snapshot?.counts.tunnels != null && <span className={`text-sm ${snapshot.counts.tunnelsDown ? 'text-hud-danger' : ''}`}>{t('header.tunnels')} {snapshot.counts.tunnels - (snapshot.counts.tunnelsDown ?? 0)}/{snapshot.counts.tunnels}</span>}
        <Button className="ml-auto" onClick={() => void refresh()}>{t('refresh')}</Button>
        <span className="w-full text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, snapshot.error)}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap items-center gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`cf-tab-${k}`} aria-selected={tab === k} aria-controls="cf-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
        {ZONE_TABS.has(tab) && snapshot && snapshot.zones.length > 0 && (
          <select aria-label={t('zones.name')} className="hud-input ml-auto rounded border border-hud-border bg-hud-surface px-2 py-1 text-sm" value={zone} onChange={(e) => setZoneSel(e.target.value)}>
            {snapshot.zones.map((z) => <option key={z.id} value={z.name}>{z.name}</option>)}
          </select>)}
      </div>
      <div id="cf-panel" role="tabpanel" aria-labelledby={`cf-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {!snapshot ? <p className="text-sm text-hud-muted">{t('loading')}</p>
          : tab === 'zones' ? <Zones snapshot={snapshot} onOpen={(z) => { setZoneSel(z); setTab('records'); }} />
          : tab === 'tunnels' ? <Tunnels instanceId={instanceId} hasAccount={hasAccount} />
          : tab === 'ddns' ? <Ddns instanceId={instanceId} canAct={canAct} />
          : !zone ? <p className="text-sm text-hud-muted">{t('zones.empty')}</p>
          : tab === 'records' ? <Records key={zone} instanceId={instanceId} zone={zone} canAct={canAct} />
          : tab === 'zone' ? <ZoneTools key={zone} instanceId={instanceId} zone={zone} canAct={canAct} />
          : tab === 'analytics' ? <Analytics key={zone} instanceId={instanceId} zone={zone} />
          : <Security key={zone} instanceId={instanceId} zone={zone} hasAccount={hasAccount} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:cloudflare');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  useWorkspaceHandoff(MODULE, (h) => { if (h.instanceId) setId(h.instanceId); });
  const current = id ?? data[0]?.id;
  const inst = data.find((i) => i.id === current);
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId={MODULE} value={current} onChange={setId} /></div>
      </div>
      {current ? <One key={current} instanceId={current} hasAccount={/^[0-9a-f]{32}$/i.test(String(inst?.config?.accountId ?? ''))} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
