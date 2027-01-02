import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, useModules, useOpenWorkspace, type WorkspaceProps } from '@ologicos/sdk';
import ConfirmDialog from './components/ConfirmDialog';
import Overview from './tabs/Overview';
import UpdatesTab from './tabs/Updates';
import Services from './tabs/Services';
import Processes from './tabs/Processes';
import { base, errText, fmtUptime, post, useAction, useHost } from './useHost';

type Tab = 'overview' | 'updates' | 'services' | 'processes';
const TABS: Tab[] = ['overview', 'updates', 'services', 'processes'];

function Host({ instanceId, tab, setTab }: { instanceId: string; tab: Tab; setTab: (t: Tab) => void }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const { data = [] } = useInstances('linux-host-monitor');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot, updates, samples, error, status, reload } = useHost(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const openWorkspace = useOpenWorkspace();
  const { data: modules = [] } = useModules();
  // Le Bastion n'expose que les instances activées (fédération SSH) et n'est ouvert qu'aux rôles admin/operator.
  const canSsh = canAct && !!inst?.enabled && modules.some((m) => m.id === 'ssh-bastion' && m.status === 'loaded');
  const check = useAction();
  const reboot = useAction();
  const [rebooting, setRebooting] = useState(false);
  const [typed, setTyped] = useState('');
  const expected = snapshot?.hostname ?? inst?.name ?? '';

  const checkNow = () => void check.run(() => post(`${base(instanceId)}/updates/check`)).then(() => reload());
  const doReboot = () => void reboot.run(() => post(`${base(instanceId)}/reboot`, { confirm: typed, confirmReboot: true }), { success: true }).then((r) => { if (r) { setRebooting(false); setTyped(''); } });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3" data-testid="lhm-header">
        <StatusDot status={status} />
        {snapshot?.os && <>
          <span className="rounded border border-hud-accent px-2 py-0.5 text-xs text-hud-primary" data-testid="lhm-os">{snapshot.os.prettyName}</span>
          <span className="text-xs text-hud-muted" data-testid="lhm-kernel">{t('header.kernel', { kernel: snapshot.kernel ?? '—', arch: snapshot.arch ?? '—' })}</span>
          <span className="text-xs text-hud-muted" data-testid="lhm-uptime">{t('header.uptime', { uptime: fmtUptime(snapshot.uptimeSec, t) })}</span></>}
        <span className="ml-auto flex items-center gap-2">
          {canSsh && <Button data-testid="lhm-ssh" onClick={() => openWorkspace('ssh-bastion', { prompt: `target:linux-host-monitor:${instanceId}` })}>{t('header.ssh')}</Button>}
          <Button data-testid="lhm-check" disabled={!canAct || check.busy} onClick={checkNow}>{check.busy ? t('updates.checking') : t('updates.check')}</Button>
          <Button data-testid="lhm-reboot" disabled={!canAct || !snapshot?.os} onClick={() => setRebooting(true)}>{t('header.reboot')}</Button>
        </span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {check.error && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, check.error)}</p>}
      </div>
      {snapshot?.rebootRequired && <p role="alert" data-testid="lhm-reboot-banner" className="rounded border border-hud-warn px-3 py-2 text-sm text-hud-warn">{t('header.rebootRequired')}</p>}
      {snapshot?.error && <p role="alert" className="text-sm text-hud-danger">{t('header.unreachable', { reason: errText(t, snapshot.error) })}</p>}
      {!snapshot?.os ? <p className="text-sm text-hud-muted">{snapshot?.error ? '' : t('loading')}</p> : (
        <>
          <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
            {TABS.map((k) => (
              <button key={k} role="tab" type="button" id={`lhm-tab-${k}`} aria-selected={tab === k} aria-controls="lhm-panel-main"
                className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>
                {t(`tabs.${k}`)}{k === 'updates' && updates?.total ? <span className={`ml-1.5 text-xs tabular-nums ${(updates.security ?? 0) > 0 ? 'text-hud-danger' : 'text-hud-warn'}`}>{updates.total}</span> : null}
                {k === 'services' && snapshot.failedServices.length ? <span className="ml-1.5 text-xs tabular-nums text-hud-danger">{snapshot.failedServices.length}</span> : null}
              </button>))}
          </div>
          <div id="lhm-panel-main" role="tabpanel" aria-labelledby={`lhm-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
            {tab === 'overview' ? <Overview snapshot={snapshot} samples={samples} />
              : tab === 'updates' ? <UpdatesTab instanceId={instanceId} summary={updates} canAct={canAct} onChanged={() => void reload()} />
              : tab === 'services' ? <Services instanceId={instanceId} canAct={canAct} />
              : <Processes instanceId={instanceId} canAct={canAct} />}
          </div>
        </>)}
      {rebooting && (
        <ConfirmDialog title={t('reboot.title')} warning={t('reboot.warn', { host: expected })} confirmLabel={t('reboot.confirm')} busy={reboot.busy} disabled={typed !== expected || !expected} error={errText(t, reboot.error)} onCancel={() => { setRebooting(false); setTyped(''); }} onConfirm={doReboot}>
          <label className="mb-3 flex flex-col gap-1 text-sm"><span className="hud-label">{t('reboot.type', { host: expected })}</span>
            <input data-testid="lhm-reboot-input" className="rounded border border-hud-border bg-hud-surface px-2 py-1" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></label>
        </ConfirmDialog>)}
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const { data = [] } = useInstances('linux-host-monitor');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [tab, setTab] = useState<Tab>('overview');
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="linux-host-monitor" value={current} onChange={setId} /></div>
      </div>
      {current ? <Host key={current} instanceId={current} tab={tab} setTab={setTab} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
