import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { errText, MODULE, useSnapshot } from './useWordpress';
import Overview from './tabs/Overview';
import Content from './tabs/Content';
import Plugins from './tabs/Plugins';

const TABS = ['overview', 'content', 'plugins'] as const;
type Tab = (typeof TABS)[number];

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:wordpress');
  const { snapshot, error, status, refresh, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        {snapshot && <span className="text-sm tabular-nums" data-testid="wp-h-latency">{t('header.latency')} {t('overview.ms', { ms: snapshot.latencyMs })}</span>}
        <Button className="ml-auto" onClick={() => void refresh()}>{t('refresh')}</Button>
        <span className="w-full text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, snapshot.error)}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap items-center gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`wp-tab-${k}`} aria-selected={tab === k} aria-controls="wp-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="wp-panel" role="tabpanel" aria-labelledby={`wp-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'overview' ? <Overview instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={() => void reload()} />
          : tab === 'content' ? <Content instanceId={instanceId} canAct={canAct} onChanged={() => void reload()} />
          : <Plugins instanceId={instanceId} canAct={canAct} onChanged={() => void reload()} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:wordpress');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  useWorkspaceHandoff(MODULE, (h) => { if (h.instanceId) setId(h.instanceId); });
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
