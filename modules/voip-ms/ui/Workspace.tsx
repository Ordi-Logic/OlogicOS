import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { errText, fmtMoney, isLow, MODULE, useSnapshot } from './useVoipms';
import Messages from './tabs/Messages';
import Sip from './tabs/Sip';
import Dids from './tabs/Dids';
import Calls from './tabs/Calls';
import Voicemail from './tabs/Voicemail';

const TABS = ['messages', 'sip', 'dids', 'calls', 'voicemail'] as const;
type Tab = (typeof TABS)[number];

function One({ instanceId, threshold, composeNonce }: { instanceId: string; threshold: number; composeNonce: number }) {
  const { t, i18n } = useTranslation('mod:voip-ms');
  const { snapshot, error, status, refresh, reload } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [tab, setTab] = useState<Tab>('messages');
  const [lastNonce, setLastNonce] = useState(0);
  if (composeNonce !== lastNonce) { setLastNonce(composeNonce); if (composeNonce > 0) setTab('messages'); }
  const low = isLow(snapshot, threshold);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={status} />
        <span className={`rounded border px-1.5 py-0.5 text-sm tabular-nums ${low ? 'border-hud-warn text-hud-warn' : 'border-hud-accent text-hud-ok'}`} data-testid="voipms-h-balance">{t('header.balance')} {fmtMoney(snapshot?.balance?.current, i18n.language)}</span>
        <span className="text-sm" data-testid="voipms-h-sip">{t('header.sip')} {snapshot ? `${snapshot.counts.sipRegistered}/${snapshot.counts.sipTotal}` : '—'}</span>
        <span className="text-sm" data-testid="voipms-h-dids">{t('header.dids')} {snapshot?.counts.dids ?? '—'}</span>
        <Button className="ml-auto" onClick={() => void refresh()}>{t('refresh')}</Button>
        <span className="w-full text-xs text-hud-muted">{snapshot ? t('lastCollect', { time: new Date(snapshot.ts).toLocaleString(i18n.language) }) : t('never')}</span>
        {error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {snapshot?.error && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, snapshot.error)}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`voipms-tab-${k}`} aria-selected={tab === k} aria-controls="voipms-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}</button>))}
      </div>
      <div id="voipms-panel" role="tabpanel" aria-labelledby={`voipms-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {!snapshot ? <p className="text-sm text-hud-muted">{t('loading')}</p>
          : tab === 'messages' ? <Messages instanceId={instanceId} snapshot={snapshot} canAct={canAct} composeNonce={composeNonce} />
          : tab === 'sip' ? <Sip snapshot={snapshot} />
          : tab === 'dids' ? <Dids instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={() => void reload()} />
          : tab === 'calls' ? <Calls instanceId={instanceId} />
          : <Voicemail instanceId={instanceId} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:voip-ms');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [nonce, setNonce] = useState(0);
  useWorkspaceHandoff(MODULE, (h) => { if (h.instanceId) setId(h.instanceId); if (h.prompt === 'new-sms') setNonce((n) => n + 1); });
  const current = id ?? data[0]?.id;
  const inst = data.find((i) => i.id === current);
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 text-hud-text">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <div className="w-60"><InstancePicker moduleId={MODULE} value={current} onChange={setId} /></div>
      </div>
      {current ? <One key={current} instanceId={current} threshold={Number(inst?.config?.lowBalanceThreshold) || 10} composeNonce={nonce} /> : <p className="text-sm text-hud-muted">{t('empty')}</p>}
    </div>
  );
}
