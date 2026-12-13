import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, type WorkspaceProps } from '@ologicos/sdk';
import Overview from './tabs/Overview';
import Databases from './tabs/Databases';
import Indexes from './tabs/Indexes';
import Activity from './tabs/Activity';
import Jobs from './tabs/Jobs';
import Console from './tabs/Console';
import { MODULE, errText, useSnapshot } from './useSqlServer';
import { useInstances } from '@ologicos/sdk';

const TABS = ['overview', 'databases', 'indexes', 'activity', 'jobs', 'console'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:sqlserver-manager');
  const { snapshot, samples, readOnly, error, status, refresh, lastEventAt, reload } = useSnapshot(instanceId);
  const isOperator = useAuthRole(['admin', 'operator']);
  const isAdmin = useAuthRole(['admin']);
  const [tab, setTab] = useState<Tab>('overview');
  const [busy, setBusy] = useState(false);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const canWrite = isOperator && !readOnly;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className="text-xs text-hud-muted" data-testid="mssql-edition">{snapshot?.edition ? `${snapshot.edition}${snapshot.productVersion ? ` · ${snapshot.productVersion}` : ''}` : '—'}</span>
        <span className={`rounded border px-2 py-0.5 text-xs font-medium ${readOnly ? 'border-hud-ok text-hud-ok' : 'border-hud-warn text-hud-warn'}`} data-testid="mssql-mode">{readOnly ? t('mode.readOnly') : t('mode.readWrite')}</span>
        <span className="text-xs text-hud-muted" data-testid="mssql-sessions">{t('header.sessions', { count: snapshot?.sessions?.active ?? 0 })}</span>
        <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`}>{live ? t('live.on') : t('live.off')}</span>
        <span className="text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        <Button className="ml-auto" disabled={busy || !isOperator} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, snapshot.error)}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`mssql-tab-${k}`} aria-selected={tab === k} aria-controls="mssql-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="mssql-panel" role="tabpanel" aria-labelledby={`mssql-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'overview' ? (snapshot ? <Overview snapshot={snapshot} samples={samples} /> : <p className="text-sm text-hud-muted">{t('loading')}</p>)
          : tab === 'databases' ? (snapshot ? <Databases snapshot={snapshot} /> : <p className="text-sm text-hud-muted">{t('loading')}</p>)
          : !isOperator ? <p className="text-sm text-hud-muted">{t('forbidden')}</p>
          : tab === 'indexes' ? <Indexes instanceId={instanceId} databases={snapshot?.databases ?? []} canWrite={canWrite} isAdmin={isAdmin} onChanged={() => void reload()} />
          : tab === 'activity' ? <Activity instanceId={instanceId} canWrite={canWrite} />
          : tab === 'jobs' ? <Jobs instanceId={instanceId} canWrite={canWrite} agent={snapshot?.agent ?? null} />
          : <Console instanceId={instanceId} databases={snapshot?.databases ?? []} readOnly={readOnly} isAdmin={isAdmin} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:sqlserver-manager');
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
