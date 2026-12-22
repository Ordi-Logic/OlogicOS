import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { base, errText, MODULE, post, useAction, useSnapshot } from './useAdguard';
import ProtectionControl from './components/ProtectionControl';
import Dashboard from './tabs/Dashboard';
import QueryLog from './tabs/QueryLog';
import Rewrites from './tabs/Rewrites';
import Filters from './tabs/Filters';

const TABS = ['dashboard', 'querylog', 'rewrites', 'filters'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:adguard-home');
  const { snapshot, setSnapshot, error, status, lastEventAt, refresh } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const { run, busy, error: actionError } = useAction();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [filtersKey, setFiltersKey] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const refreshFilters = async () => {
    const r = await run(() => post<{ updated: number }>(`${base(instanceId)}/filters/refresh`));
    if (r) { setNotice(t('filters.refreshed', { count: r.updated })); setFiltersKey((k) => k + 1); }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        {snapshot?.version && <span className="text-xs text-hud-muted" data-testid="adguard-version">{snapshot.version}</span>}
        <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`}>{live ? t('live.on') : t('live.off')}</span>
        <ProtectionControl instanceId={instanceId} snapshot={snapshot} canAct={canAct} onSnapshot={setSnapshot} />
        <span className="ml-auto flex gap-2">
          {canAct && <Button disabled={busy} onClick={() => void refreshFilters()}>{t('filters.refresh')}</Button>}
          <Button onClick={() => void refresh()}>{t('refresh')}</Button>
        </span>
        <span className="w-full text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {actionError && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, actionError)}</p>}
        {notice && <p role="status" className="w-full text-sm text-hud-ok">{notice}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`agh-tab-${k}`} aria-selected={tab === k} aria-controls="agh-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="agh-panel" role="tabpanel" aria-labelledby={`agh-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'dashboard' ? (snapshot?.kpi || snapshot?.alerts?.length ? <Dashboard snapshot={snapshot} /> : <p className="text-sm text-hud-muted">{snapshot?.error ? t(`errors.${snapshot.error}`, { defaultValue: snapshot.error }) : t('loading')}</p>)
          : tab === 'querylog' ? <QueryLog instanceId={instanceId} canAct={canAct} />
          : tab === 'rewrites' ? <Rewrites instanceId={instanceId} canAct={canAct} />
          : <Filters instanceId={instanceId} canAct={canAct} refreshKey={filtersKey} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:adguard-home');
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
