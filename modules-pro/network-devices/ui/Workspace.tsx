import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, type WorkspaceProps } from '@ologicos/sdk';
import CapabilityBadges from './components/CapabilityBadges';
import FaceplateTab from './tabs/Faceplate';
import Routing from './tabs/Routing';
import VlanMac from './tabs/VlanMac';
import Config from './tabs/Config';
import Dhcp from './tabs/Dhcp';
import Neighbors from './tabs/Neighbors';
import ModelManager from './tabs/ModelManager';
import { isL3, useModel, useSnapshot, type Model } from './useNetworkDevices';

type Tab = 'faceplate' | 'routing' | 'vlanmac' | 'neighbors' | 'dhcp' | 'config' | 'models';
const LIVE_MS = 3;

function Device({ instanceId, tab, setTab, protocol }: { instanceId: string; tab: Tab; setTab: (t: Tab) => void; protocol: string }) {
  const { t, i18n } = useTranslation('mod:network-devices');
  const { snapshot, samples, error, status, refresh, lastEventAt, reload } = useSnapshot(instanceId);
  const model = useModel(snapshot?.identity.modelId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [busy, setBusy] = useState(false);
  const live = lastEventAt > 0 && Date.now() - lastEventAt < LIVE_MS * 60_000;
  const cliEnabled = protocol !== 'snmp-only';
  const l3 = isL3(snapshot?.identity);
  // Onglets conditionnés par le modèle : Routage = routeur / switch L3 ; Config = CLI disponible.
  // L'onglet DHCP n'apparaît que si le serveur DHCP a été DÉTECTÉ sur l'équipement (capabilities.dhcpServer).
  const dhcp = snapshot?.capabilities?.dhcpServer === true;
  // L'onglet Voisins n'apparaît que si LLDP ou CDP a été DÉTECTÉ sur l'équipement.
  const nb = snapshot?.capabilities?.lldp === true || snapshot?.capabilities?.cdp === true;
  const tabs = useMemo<Tab[]>(() => ['faceplate', ...(l3 ? ['routing' as const] : []), 'vlanmac', ...(nb ? ['neighbors' as const] : []), ...(dhcp ? ['dhcp' as const] : []), 'config'], [l3, nb, dhcp]);
  const active = tabs.includes(tab) ? tab : 'faceplate';

  const header = (
    <div className="flex flex-wrap items-center gap-3" data-testid="nd-header">
      <StatusDot status={status} />
      {snapshot?.identity && (
        <>
          <span className="rounded border border-hud-accent px-2 py-0.5 text-xs text-hud-primary" data-testid="nd-type">{t(`deviceType.${snapshot.identity.deviceType}`)}</span>
          <span className="text-sm" data-testid="nd-model">{snapshot.identity.vendor} {snapshot.identity.modelName}</span>
          <CapabilityBadges caps={(model as Model | null)?.capabilities} />
        </>)}
      <span className={`text-xs ${live ? 'text-hud-ok' : 'text-hud-muted'}`} data-testid="nd-live">{live ? t('live.on') : t('live.off')}</span>
      <span className="text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
      <Button disabled={busy || !canAct} onClick={() => { setBusy(true); void refresh().finally(() => setBusy(false)); }}>{t('refresh')}</Button>
      {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
    </div>
  );
  if (!snapshot?.identity) return <div className="flex flex-col gap-3">{header}<p className="text-sm text-hud-muted">{snapshot?.error ? t(`errors.${snapshot.error}`, { defaultValue: snapshot.error }) : t('loading')}</p></div>;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {header}
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
        {tabs.map((k) => (
          <button key={k} role="tab" type="button" id={`nd-tab-${k}`} aria-selected={active === k} aria-controls="nd-panel-main"
            className={`px-3 py-1.5 text-sm ${active === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="nd-panel-main" role="tabpanel" aria-labelledby={`nd-tab-${active}`} className="min-h-0 flex-1 overflow-auto">
        {active === 'faceplate' ? <FaceplateTab instanceId={instanceId} snapshot={snapshot} samples={samples} model={model} canAct={canAct} cliEnabled={cliEnabled} onChanged={() => void refresh().then(reload)} />
          : active === 'routing' ? <Routing snapshot={snapshot} />
          : active === 'vlanmac' ? <VlanMac instanceId={instanceId} hosts={snapshot.capabilities?.macTable === true} neighbors={nb} />
          : active === 'neighbors' ? <Neighbors instanceId={instanceId} />
          : active === 'dhcp' ? <Dhcp instanceId={instanceId} canAct={canAct && cliEnabled} canReserve={snapshot.capabilities?.dhcpReservations === true} />
          : <Config instanceId={instanceId} model={model} canAct={canAct} cliEnabled={cliEnabled} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:network-devices');
  const { data = [] } = useInstances('network-devices');
  const isAdmin = useAuthRole(['admin']);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [tab, setTab] = useState<Tab>('faceplate');
  const [models, setModels] = useState(false);
  const current = id ?? data[0]?.id;
  const inst = data.find((i) => i.id === current);
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        {!models && <div className="w-60"><InstancePicker moduleId="network-devices" value={current} onChange={setId} /></div>}
        <Button data-testid="nd-models-toggle" aria-pressed={models} onClick={() => setModels((v) => !v)}>{models ? t('tabs.backToDevices') : t('tabs.models')}</Button>
      </div>
      {models ? <div className="min-h-0 flex-1 overflow-auto"><ModelManager canEdit={isAdmin} /></div>
        : current ? <Device key={current} instanceId={current} tab={tab} setTab={setTab} protocol={String(inst?.config?.protocolPriority ?? 'ssh+snmp')} />
        : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
