import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InstancePicker, useAuthRole, useInstances, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { errText, MODULE, useOverview } from './api';
import Setup from './Setup';
import Status from './tabs/Status';
import Deploy from './tabs/Deploy';
import Env from './tabs/Env';
import Scripts from './tabs/Scripts';
import Launch from './tabs/Launch';
import Logs from './tabs/Logs';
import Host from './tabs/Host';

type Tab = 'status' | 'deploy' | 'env' | 'scripts' | 'launch' | 'logs' | 'host';
const TABS: Tab[] = ['status', 'deploy', 'env', 'scripts', 'launch', 'logs', 'host'];
const PER_APP: Tab[] = ['env', 'scripts', 'launch', 'logs'];
const NEW = '';

function HostView({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const { data, error, reload } = useOverview(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('status');
  const [selected, setSelected] = useState<string | null>(null);
  const app = data?.apps.find((a) => a.name === (selected ?? data.apps[0]?.name)) ?? null;
  const changed = () => void reload();
  const tabs = TABS.filter((k) => canAct || !['deploy', 'logs', 'host'].includes(k));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-hud-muted">
        {data && <span>{t(`runtime.${data.runtime}`)} · Node {data.node} · PM2 {data.pm2 ?? '—'}</span>}
        {(PER_APP.includes(tab) || tab === 'deploy') && data && (
          <label className="flex items-center gap-2"><span className="hud-label">{t('app')}</span>
            <select className="rounded border border-hud-border bg-hud-surface px-2 py-1 text-sm text-hud-text" data-testid="pm-app" value={selected ?? app?.name ?? NEW} onChange={(e) => setSelected(e.target.value)}>
              {data.apps.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
              {tab === 'deploy' && <option value={NEW}>{t('deploy.new')}</option>}
            </select></label>)}
        {canAct && data && <button type="button" data-testid="pm-new-project" className="text-hud-primary hover:underline" onClick={() => { setSelected(NEW); setTab('deploy'); }}>+ {t('deploy.new')}</button>}
        {data && data.apps.some((a) => a.reachable === false) && <span className="text-hud-warn">{t('unreachable', { apps: data.apps.filter((a) => a.reachable === false).map((a) => a.name).join(', ') })}</span>}
      </div>
      {canAct && <Setup instanceId={instanceId} onReady={changed} />}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {data?.error && <p role="alert" className="text-sm text-hud-warn">{errText(t, data.error)}</p>}
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {tabs.map((k) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} data-testid={`pm-tab-${k}`} onClick={() => setTab(k)}
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-auto">
        {tab === 'host' ? <Host instanceId={instanceId} onChanged={changed} />
          : !data ? <p className="text-sm text-hud-muted">{t('loading')}</p>
          : tab === 'status' ? <Status instanceId={instanceId} data={data} canAct={canAct} onChanged={changed} onSelect={(n) => { setSelected(n); setTab('launch'); }} />
          : tab === 'deploy' ? <Deploy key={selected ?? 'auto'} instanceId={instanceId} app={app} canAct={canAct} onChanged={changed} />
          : !app ? <p className="text-sm text-hud-muted">{t('noApp')}</p>
          : tab === 'env' ? <Env key={app.name} instanceId={instanceId} app={app.name} canAct={canAct} />
          : tab === 'scripts' ? <Scripts key={app.name} instanceId={instanceId} app={app} canAct={canAct} />
          : tab === 'launch' ? <Launch key={app.name} instanceId={instanceId} app={app} canAct={canAct} onChanged={changed} />
          : <Logs key={app.name} instanceId={instanceId} name={app.name} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:nodejs-pm2');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  useWorkspaceHandoff(MODULE, (h) => { if (h.instanceId) setId(h.instanceId); });
  const current = id && data.some((i) => i.id === id) ? id : data[0]?.id;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4" data-testid="pm-workspace">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <InstancePicker moduleId={MODULE} value={current} onChange={(v) => setId(v)} className="max-w-xs" />
      </div>
      {!current ? <p className="text-sm text-hud-muted">{t('empty')}</p> : <HostView key={current} instanceId={current} />}
    </div>
  );
}
