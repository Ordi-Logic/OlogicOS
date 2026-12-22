import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import Overview from './tabs/Overview';
import Activity from './tabs/Activity';
import Explorer from './tabs/Explorer';
import Maintenance from './tabs/Maintenance';
import { MODULE, cacheClass, connClass, errText, fmtPct, fmtUptime, useSnapshot } from './usePostgres';

const TABS = ['overview', 'activity', 'sql', 'maintenance'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;
const TEMPLATES = new Set(['template0', 'template1']);

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:postgres-manager');
  const { snapshot, samples, allowWrite, error, status, refresh, lastEventAt } = useSnapshot(instanceId);
  const isOperator = useAuthRole(['admin', 'operator']);
  const isAdmin = useAuthRole(['admin']);
  const [tab, setTab] = useState<Tab>('overview');
  const [db, setDb] = useState('');
  const [busy, setBusy] = useState(false);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const names = (snapshot?.databases ?? []).map((d) => d.name).filter((n) => !TEMPLATES.has(n));
  const current = names.includes(db) ? db : (snapshot?.database && names.includes(snapshot.database) ? snapshot.database : names[0] ?? '');
  useEffect(() => { setDb(''); }, [instanceId]);
  const c = snapshot?.connections;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className="rounded border border-hud-border px-2 py-0.5 text-xs" data-testid="pg-version">{snapshot?.version ?? '—'}{snapshot?.role ? ` · ${t(`role.${snapshot.role}`)}` : ''}</span>
        <span className="rounded border border-hud-border px-2 py-0.5 text-xs" data-testid="pg-uptime">{t('header.uptime')} {fmtUptime(snapshot?.uptimeSec, t)}</span>
        <span className={`rounded border border-hud-border px-2 py-0.5 text-xs ${cacheClass(snapshot?.totals.cacheHitPct)}`} data-testid="pg-cache">{t('header.cache')} {fmtPct(snapshot?.totals.cacheHitPct)}</span>
        <span className={`rounded border border-hud-border px-2 py-0.5 text-xs ${connClass(c?.usedPct)}`} data-testid="pg-conn">{t('header.connections')} {c ? `${c.total} / ${c.max ?? '—'}` : '—'}</span>
        <span className={`rounded border px-2 py-0.5 text-xs font-medium ${allowWrite ? 'border-hud-warn text-hud-warn' : 'border-hud-ok text-hud-ok'}`} data-testid="pg-header-mode">{allowWrite ? t('mode.readWrite') : t('mode.readOnly')}</span>
        <label className="ml-auto flex items-center gap-2 text-xs text-hud-muted">{t('header.database')}
          <select className="rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm text-hud-text" value={current} onChange={(e) => setDb(e.target.value)} data-testid="pg-db-select" aria-label={t('header.database')}>
            {names.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`}>{live ? t('live.on') : t('live.off')}</span>
        <span className="text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        <Button disabled={busy || !isOperator} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, snapshot.error)}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`pg-tab-${k}`} aria-selected={tab === k} aria-controls="pg-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="pg-panel" role="tabpanel" aria-labelledby={`pg-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'overview' ? (snapshot ? <Overview snapshot={snapshot} samples={samples} /> : <p className="text-sm text-hud-muted">{t('loading')}</p>)
          : !isOperator ? <p className="text-sm text-hud-muted">{t('forbidden')}</p>
          : tab === 'activity' ? <Activity instanceId={instanceId} canAct={isOperator} />
          : !current ? <p className="text-sm text-hud-muted">{t('loading')}</p>
          : tab === 'sql' ? <Explorer instanceId={instanceId} database={current} allowWrite={allowWrite} isAdmin={isAdmin} />
          : <Maintenance instanceId={instanceId} database={current} cached={snapshot?.maintenance ?? null} canAct={isOperator} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:postgres-manager');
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
