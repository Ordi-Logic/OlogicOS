import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import ConfirmDialog from './components/ConfirmDialog';
import ApFleet from './tabs/ApFleet';
import Clients from './tabs/Clients';
import Wlans from './tabs/Wlans';
import Console from './tabs/Console';
import { base, errText, post, useAction, useSnapshot } from './useCme';

type Tab = 'aps' | 'clients' | 'wlans' | 'console';
const TABS: Tab[] = ['aps', 'clients', 'wlans', 'console'];
const LIVE_MS = 3;

function Controller({ instanceId, tab, setTab }: { instanceId: string; tab: Tab; setTab: (t: Tab) => void }) {
  const { t, i18n } = useTranslation('mod:cisco-mobility-express');
  const { snapshot, error, status, refresh, lastEventAt, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(false);
  const save = useAction();
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const c = snapshot?.controller;
  const dirty = snapshot?.configDirty === true && !saved;
  const counts = useMemo(() => ({ aps: snapshot?.aps.length ?? 0, clients: snapshot?.clients.length ?? 0, wlans: snapshot?.wlans.length ?? 0 }), [snapshot]);

  const header = (
    <div className="flex flex-wrap items-center gap-3" data-testid="cme-header">
      <StatusDot status={status} />
      {c?.masterAp && <span className="rounded border border-hud-accent px-2 py-0.5 text-xs text-hud-primary" data-testid="cme-master">{t('header.master')} : {c.masterAp}</span>}
      {c?.aireosVersion && <span className="text-xs text-hud-muted" data-testid="cme-version">{t('header.version', { version: c.aireosVersion })}</span>}
      <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`} data-testid="cme-live">{live ? t('live.on') : t('live.off')}</span>
      <span className="text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
      <Button disabled={busy || !canAct} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
      <span className="ml-auto flex items-center gap-2">
        <span role="status" data-testid="cme-save-state" className={`text-xs ${dirty ? 'text-hud-warn' : 'text-hud-ok'}`}>{snapshot ? (dirty ? t('header.unsaved') : t('header.saved')) : ''}</span>
        <Button variant="primary" data-testid="cme-save" disabled={!canAct || !snapshot || save.busy} onClick={() => setConfirm(true)}>{save.busy ? t('header.saving') : t('header.saveConfig')}</Button>
      </span>
      {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
    </div>
  );
  if (!snapshot?.controller) return <div className="flex flex-col gap-3">{header}<p className="text-sm text-hud-muted">{snapshot?.error ? errText(t, snapshot.error) : t('loading')}</p></div>;
  const changed = () => { setSaved(false); void reload(); };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {header}
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`cme-tab-${k}`} aria-selected={tab === k} aria-controls="cme-panel-main"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>
            {t(`tabs.${k}`)}{k !== 'console' ? <span className="ml-1.5 text-xs text-hud-muted tabular-nums">{counts[k]}</span> : null}
          </button>))}
      </div>
      <div id="cme-panel-main" role="tabpanel" aria-labelledby={`cme-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'aps' ? <ApFleet instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={changed} />
          : tab === 'clients' ? <Clients instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={changed} />
          : tab === 'wlans' ? <Wlans instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={changed} />
          : <Console instanceId={instanceId} snapshot={snapshot} canAct={canAct} />}
      </div>
      {confirm && (
        <ConfirmDialog title={t('header.confirmTitle')} warning={t('header.confirmWarn')} confirmLabel={t('header.saveConfig')} busy={save.busy} error={errText(t, save.error)} onCancel={() => setConfirm(false)}
          onConfirm={() => void save.run(() => post(`${base(instanceId)}/save`)).then((r) => { if (r) { setConfirm(false); setSaved(true); void reload(); } })} />)}
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const { data = [] } = useInstances('cisco-mobility-express');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [tab, setTab] = useState<Tab>('aps');
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="cisco-mobility-express" value={current} onChange={setId} /></div>
      </div>
      {current ? <Controller key={current} instanceId={current} tab={tab} setTab={setTab} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
