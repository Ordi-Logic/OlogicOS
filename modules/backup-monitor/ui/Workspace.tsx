import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { fmtBytes, mainStore, useSnapshot, type Snapshot } from './useBackup';
import Assets from './tabs/Assets';
import Jobs from './tabs/Jobs';
import Datastores from './tabs/Datastores';
import Integration from './tabs/Integration';

const LIVE_MS = 3 * 60_000;

function Kpi({ label, value, tone = 'text-hud-primary', id }: { label: string; value: string; tone?: string; id: string }) {
  return <div className="rounded border border-hud-border bg-hud-surface p-3"><p className="hud-label">{label}</p><p className={`text-xl tabular-nums ${tone}`} data-testid={id}>{value}</p></div>;
}

function Kpis({ s }: { s: Snapshot }) {
  const { t } = useTranslation('mod:backup-monitor');
  const ds = mainStore(s);
  const bad = s.summary.stale + s.summary.failed;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Kpi id="kpi-protected" label={t('kpi.protected')} value={`${s.summary.protected} / ${s.summary.total}`} tone={bad ? 'text-hud-warn' : 'text-hud-ok'} />
      <Kpi id="kpi-bad" label={t('kpi.outOfRpo')} value={String(bad)} tone={s.summary.failed ? 'text-hud-danger' : bad ? 'text-hud-warn' : 'text-hud-ok'} />
      <Kpi id="kpi-capacity" label={t('kpi.capacity')} value={ds ? `${ds.usedPct?.toFixed(1) ?? '—'} % · ${fmtBytes(ds.availB, t)}` : '—'} tone={ds?.alert ? 'text-hud-warn' : 'text-hud-primary'} />
      <Kpi id="kpi-dedup" label={t('kpi.dedup')} value={ds?.dedupFactor ? `${ds.dedupFactor}x` : '—'} />
    </div>
  );
}

function One({ instanceId, providerType }: { instanceId: string; providerType: string }) {
  const { t, i18n } = useTranslation('mod:backup-monitor');
  const { snapshot, error, status, refresh, lastEventAt, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const push = providerType === 'webhook-push';
  const tabs = ['assets', 'jobs', ...(push ? [] : ['datastores']), ...(push ? ['integration'] : [])] as const;
  const [tab, setTab] = useState<string>('assets');
  const [busy, setBusy] = useState(false);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`}>{live ? t('live.on') : t('live.off')}</span>
        <span className="text-xs text-hud-muted" data-testid="backup-last">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        <Button className="ml-auto" disabled={busy || !canAct} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{t(`errors.${snapshot.error}`, { defaultValue: snapshot.error })}</p>}
      </div>
      {!snapshot ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
        <>
          <Kpis s={snapshot} />
          {snapshot.unavailable?.length > 0 && <p className="text-xs text-hud-warn" role="status">{t('partial', { count: snapshot.unavailable.length })}</p>}
          <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
            {tabs.map((k) => (
              <button key={k} role="tab" type="button" id={`bk-tab-${k}`} aria-selected={tab === k} aria-controls="bk-panel"
                className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
          </div>
          <div id="bk-panel" role="tabpanel" aria-labelledby={`bk-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
            {tab === 'assets' ? <Assets instanceId={instanceId} snapshot={snapshot} canAct={canAct} providerType={providerType} onChanged={() => void reload()} />
              : tab === 'jobs' ? <Jobs instanceId={instanceId} snapshot={snapshot} canAct={canAct} providerType={providerType} />
              : tab === 'datastores' ? <Datastores instanceId={instanceId} snapshot={snapshot} canAct={canAct} providerType={providerType} onChanged={() => void reload()} />
              : <Integration instanceId={instanceId} />}
          </div>
        </>)}
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:backup-monitor');
  const { data = [] } = useInstances('backup-monitor');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const current = id ?? data[0]?.id;
  const inst = data.find((i) => i.id === current);
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="backup-monitor" value={current} onChange={setId} /></div>
      </div>
      {current && inst ? <One key={current} instanceId={current} providerType={String(inst.config?.providerType ?? 'pbs')} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
