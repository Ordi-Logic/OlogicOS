import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { base, errText, fmtMbps, MODULE, post, useAction, useSnapshot } from './useJellyfin';
import NowPlaying from './tabs/NowPlaying';
import Libraries from './tabs/Libraries';
import Tasks from './tabs/Tasks';

const TABS = ['nowplaying', 'libraries', 'tasks'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;

function One({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:jellyfin');
  const { snapshot, setSnapshot, error, status, lastEventAt, refresh, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const { run, busy, error: actionError } = useAction();
  const [tab, setTab] = useState<Tab>('nowplaying');
  const [notice, setNotice] = useState<string | null>(null);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const scanAll = async () => {
    const r = await run(() => post(`${base(instanceId)}/libraries/scan`));
    if (r) { setNotice(t('header.scanAllDone')); void reload(); }
  };
  const upd = snapshot?.update;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        {snapshot?.server.version && (
          <span className="inline-flex items-center gap-1 rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted" data-testid="jellyfin-version" title={upd?.available ? t('header.updateAvailable') : t('header.upToDate')}>
            {snapshot.server.version}
            {upd?.available && <span role="img" aria-label={t('header.updateAvailable')} className="inline-block h-2 w-2 rounded-full bg-hud-warn" data-testid="jellyfin-update-dot" />}
          </span>
        )}
        <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`}>{live ? t('live.on') : t('live.off')}</span>
        <span className="text-sm tabular-nums" data-testid="jellyfin-streams"><span className="hud-label mr-1">{t('header.streams')}</span>{snapshot?.counts.total ?? '—'}</span>
        <span className="text-sm tabular-nums" data-testid="jellyfin-bandwidth"><span className="hud-label mr-1">{t('header.bandwidth')}</span>{fmtMbps(snapshot?.bandwidth.totalMbps, i18n.language)}</span>
        <span className="ml-auto flex gap-2">
          {canAct && <Button disabled={busy} onClick={() => void scanAll()}>{t('header.scanAll')}</Button>}
          <Button onClick={() => void refresh()}>{t('refresh')}</Button>
        </span>
        <span className="w-full text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {actionError && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, actionError)}</p>}
        {notice && <p role="status" className="w-full text-sm text-hud-ok">{notice}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`jellyfin-tab-${k}`} aria-selected={tab === k} aria-controls="jellyfin-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="jellyfin-panel" role="tabpanel" aria-labelledby={`jellyfin-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {!snapshot?.server ? <p className="text-sm text-hud-muted">{snapshot?.error ? errText(t, snapshot.error) : t('loading')}</p>
          : tab === 'nowplaying' ? <NowPlaying instanceId={instanceId} snapshot={snapshot} canAct={canAct} onSnapshot={setSnapshot} />
          : tab === 'libraries' ? <Libraries instanceId={instanceId} snapshot={snapshot} />
          : <Tasks instanceId={instanceId} snapshot={snapshot} canAct={canAct} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:jellyfin');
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
