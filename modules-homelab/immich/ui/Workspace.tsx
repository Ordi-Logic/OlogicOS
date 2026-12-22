import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { errText, MODULE, useSnapshot } from './useImmich';
import Overview from './tabs/Overview';
import Albums from './tabs/Albums';
import Users from './tabs/Users';
import Libraries from './tabs/Libraries';
import Jobs from './tabs/Jobs';

const TABS = ['overview', 'albums', 'users', 'libraries', 'jobs'] as const;
type Tab = (typeof TABS)[number];

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:immich');
  const { snapshot, setSnapshot, error, status, refresh } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        {snapshot?.server.version && <span className="rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted" data-testid="immich-version">{snapshot.server.version}</span>}
        <span className="ml-auto"><Button onClick={() => void refresh()}>{t('refresh')}</Button></span>
        <span className="w-full text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`immich-tab-${k}`} aria-selected={tab === k} aria-controls="immich-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="immich-panel" role="tabpanel" aria-labelledby={`immich-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {!snapshot?.server ? <p className="text-sm text-hud-muted">{snapshot?.error ? errText(t, snapshot.error) : t('loading')}</p>
          : tab === 'overview' ? <Overview snapshot={snapshot} />
          : tab === 'albums' ? <Albums instanceId={instanceId} canAct={canAct} />
          : tab === 'users' ? <Users instanceId={instanceId} canAct={canAct} />
          : tab === 'libraries' ? <Libraries instanceId={instanceId} canAct={canAct} />
          : <Jobs instanceId={instanceId} jobs={snapshot.jobs} canAct={canAct} onSnapshot={setSnapshot} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:immich');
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
