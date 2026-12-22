import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import Overview from './tabs/Overview';
import Processes from './tabs/Processes';
import Explorer from './tabs/Explorer';
import Health from './tabs/Health';
import { MODULE, connClass, errText, fmtPct, fmtUptime, hitClass, useSnapshot } from './useMysql';

const TABS = ['overview', 'processes', 'sql', 'health'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:mysql-manager');
  const { snapshot, samples, allowWrite, error, status, refresh, lastEventAt } = useSnapshot(instanceId);
  const isOperator = useAuthRole(['admin', 'operator']);
  const isAdmin = useAuthRole(['admin']);
  const [tab, setTab] = useState<Tab>('overview');
  const [db, setDb] = useState('');
  const [busy, setBusy] = useState(false);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const names = (snapshot?.databases ?? []).map((d) => d.name);
  const current = names.includes(db) ? db : names[0] ?? '';
  useEffect(() => { setDb(''); }, [instanceId]);
  const c = snapshot?.connections;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className="rounded border border-hud-border px-2 py-0.5 text-xs" data-testid="my-version">{snapshot?.version ?? '—'}</span>
        <span className="rounded border border-hud-border px-2 py-0.5 text-xs" data-testid="my-uptime">{t('header.uptime')} {fmtUptime(snapshot?.uptimeSec, t)}</span>
        <span className={`rounded border border-hud-border px-2 py-0.5 text-xs ${hitClass(snapshot?.innodb?.hitPct)}`} data-testid="my-hit">{t('header.hit')} {fmtPct(snapshot?.innodb?.hitPct)}</span>
        <span className={`rounded border border-hud-border px-2 py-0.5 text-xs ${connClass(c?.usedPct)}`} data-testid="my-conn">{t('header.connections')} {c ? `${c.connected ?? '—'} / ${c.max ?? '—'}` : '—'}</span>
        <span className={`rounded border px-2 py-0.5 text-xs font-medium ${allowWrite ? 'border-hud-warn text-hud-warn' : 'border-hud-ok text-hud-ok'}`} data-testid="my-header-mode">{allowWrite ? t('mode.readWrite') : t('mode.readOnly')}</span>
        <label className="ml-auto flex items-center gap-2 text-xs text-hud-muted">{t('header.database')}
          <select className="rounded-md border border-hud-border bg-hud-surface px-2 py-1 text-sm text-hud-text" value={current} onChange={(e) => setDb(e.target.value)} data-testid="my-db-select" aria-label={t('header.database')}>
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
          <button key={k} role="tab" type="button" id={`my-tab-${k}`} aria-selected={tab === k} aria-controls="my-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="my-panel" role="tabpanel" aria-labelledby={`my-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'overview' ? (snapshot ? <Overview snapshot={snapshot} samples={samples} /> : <p className="text-sm text-hud-muted">{t('loading')}</p>)
          : !isOperator ? <p className="text-sm text-hud-muted">{t('forbidden')}</p>
          : tab === 'processes' ? <Processes instanceId={instanceId} canAct={isOperator} />
          : tab === 'sql' ? <Explorer instanceId={instanceId} database={current} databases={names} onDatabase={setDb} allowWrite={allowWrite} isAdmin={isAdmin} />
          : <Health instanceId={instanceId} cached={snapshot?.maintenance ?? null} canAct={isOperator} isAdmin={isAdmin} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:mysql-manager');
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
