import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import { useSnapshot } from './useOpnsense';
import Overview from './tabs/Overview';
import Interfaces from './tabs/Interfaces';
import Firewall from './tabs/Firewall';
import Services from './tabs/Services';
import Acme from './tabs/Acme';
import Haproxy from './tabs/Haproxy';
import Nginx from './tabs/Nginx';

const BASE_TABS = ['overview', 'network', 'firewall', 'services'] as const;
type Tab = (typeof BASE_TABS)[number] | 'acme' | 'haproxy' | 'nginx';

function Detail({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:opnsense');
  const { snapshot, samples, pending, error, status, refresh, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [chosen, setTab] = useState<Tab>('overview');
  // Onglets plugins : seulement ceux détectés sur cette instance ; si l'onglet actif disparaît, retour à la vue d'ensemble.
  const caps = snapshot?.capabilities;
  const TABS: Tab[] = [...BASE_TABS, ...(caps?.acme ? ['acme' as const] : []), ...(caps?.haproxy ? ['haproxy' as const] : []), ...(caps?.nginx ? ['nginx' as const] : [])];
  const tab: Tab = TABS.includes(chosen) ? chosen : 'overview';
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className="text-xs text-hud-muted" data-testid="opnsense-last">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        <Button className="ml-auto" disabled={busy || !canAct} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
      </div>
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`opn-tab-${k}`} aria-selected={tab === k} aria-controls="opn-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      <div id="opn-panel" role="tabpanel" aria-labelledby={`opn-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {!snapshot || !snapshot.system ? <p className="text-sm text-hud-muted">{snapshot?.error ? t(`errors.${snapshot.error}`, { defaultValue: snapshot.error }) : t('loading')}</p>
          : tab === 'overview' ? <Overview snapshot={snapshot} samples={samples} />
          : tab === 'network' ? <Interfaces instanceId={instanceId} snapshot={snapshot} />
          : tab === 'firewall' ? <Firewall instanceId={instanceId} canAct={canAct} pending={pending} onChanged={() => void reload()} />
          : tab === 'acme' ? <Acme instanceId={instanceId} canAct={canAct} onChanged={() => void reload()} />
          : tab === 'haproxy' ? <Haproxy instanceId={instanceId} canAct={canAct} hasAcme={!!caps?.acme} onChanged={() => void reload()} />
          : tab === 'nginx' ? <Nginx instanceId={instanceId} canAct={canAct} onChanged={() => void reload()} />
          : <Services instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={() => void refresh()} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:opnsense');
  const { data = [] } = useInstances('opnsense');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const current = id ?? data[0]?.id;
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId="opnsense" value={current} onChange={setId} /></div>
      </div>
      {current ? <Detail key={current} instanceId={current} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
