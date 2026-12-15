import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { mergeSnapshots, useAllSnapshots, useSnapshot, type View } from './useProxmox';
import Overview from './tabs/Overview';
import Guests, { type GuestRow } from './tabs/Guests';
import StorageTasks from './tabs/StorageTasks';
import Updates from './tabs/Updates';
import GuestDrawer from './components/GuestDrawer';

const TABS = ['overview', 'guests', 'storage', 'updates'] as const;
type Tab = (typeof TABS)[number];
const LIVE_MS = 3;

function Body({ view, multi, canAct, onChanged, header }: { view: View; multi: boolean; canAct: boolean; onChanged: () => void; header: React.ReactNode }) {
  const { t } = useTranslation('mod:proxmox-ve');
  const [tab, setTab] = useState<Tab>('overview');
  const [open, setOpen] = useState<GuestRow | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {header}
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`pve-tab-${k}`} aria-selected={tab === k} aria-controls="pve-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="pve-panel" role="tabpanel" aria-labelledby={`pve-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {tab === 'overview' ? <Overview view={view} multi={multi} />
          : tab === 'guests' ? <Guests view={view} multi={multi} canAct={canAct} onOpen={setOpen} onChanged={onChanged} />
          : tab === 'updates' ? <Updates view={view} multi={multi} canAct={canAct} />
          : <StorageTasks view={view} multi={multi} />}
      </div>
      {open && <GuestDrawer key={`${open.instanceId}/${open.id}`} guest={open} canAct={canAct} onClose={() => setOpen(null)} onChanged={onChanged} />}
    </div>
  );
}

function One({ instanceId, name }: { instanceId: string; name: string }) {
  const { t, i18n } = useTranslation('mod:proxmox-ve');
  const { snapshot, error, status, refresh, lastEventAt, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [busy, setBusy] = useState(false);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const view = useMemo(() => mergeSnapshots([{ id: instanceId, name, snapshot: snapshot?.nodes ? snapshot : null }]), [instanceId, name, snapshot]);
  const header = (
    <div className="flex flex-wrap items-center gap-3">
      <StatusDot status={status} />
      <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`} data-testid="proxmox-live">{live ? t('live.on') : t('live.off')}</span>
      <span className="text-xs text-hud-muted" data-testid="proxmox-last">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
      <Button className="ml-auto" disabled={busy || !canAct} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
      {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
    </div>
  );
  if (!snapshot?.nodes?.length) return <div className="flex flex-col gap-3">{header}<p className="text-sm text-hud-muted">{snapshot?.error ? t(`errors.${snapshot.error}`, { defaultValue: snapshot.error }) : t('loading')}</p></div>;
  return <Body view={view} multi={false} canAct={canAct} onChanged={() => void reload()} header={header} />;
}

function All({ instances }: { instances: { id: string; name: string }[] }) {
  const { t } = useTranslation('mod:proxmox-ve');
  const items = useAllSnapshots(instances, true);
  const canAct = useAuthRole(['admin', 'operator']);
  const view = useMemo(() => mergeSnapshots(items), [items]);
  const header = <p className="text-xs text-hud-muted">{t('all.summary', { count: instances.length })}</p>;
  return <Body view={view} multi canAct={canAct} onChanged={() => undefined} header={header} />;
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:proxmox-ve');
  const { data = [] } = useInstances('proxmox-ve');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [all, setAll] = useState(false);
  const current = id ?? data[0]?.id;
  const enabled = data.filter((i) => i.enabled).map((i) => ({ id: i.id, name: i.name }));
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="proxmox-ve" value={all ? undefined : current} allowAll onChange={(v) => { setAll(!v); setId(v); }} /></div>
      </div>
      {all && data.length > 0 ? <All key="all" instances={enabled} />
        : current ? <One key={current} instanceId={current} name={data.find((i) => i.id === current)?.name ?? ''} />
        : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
