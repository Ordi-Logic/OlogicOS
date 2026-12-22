import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, inputClass, useInstances, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import { MODULE, connClass, errText, useHA, useUpdates } from './useHomeAssistant';
import Dashboard from './tabs/Dashboard';
import Explorer from './tabs/Explorer';
import Scenes from './tabs/Scenes';
import Security from './tabs/Security';
import UpdatesTab from './tabs/Updates';
import System from './tabs/System';

const TABS = ['dashboard', 'explorer', 'scenes', 'security', 'updates', 'system'] as const;
type Tab = (typeof TABS)[number];

function One({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:home-assistant');
  const { data = [] } = useInstances(MODULE);
  const ha = useHA(instanceId);
  const updates = useUpdates(instanceId);
  const [tab, setTab] = useState<Tab>('dashboard');
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const inst = data.find((i) => i.id === instanceId);
  const c = ha.connection;
  useEffect(() => { const h = setTimeout(() => setQ(input.trim()), 200); return () => clearTimeout(h); }, [input]);

  // Recherche globale instantanée : saisir bascule vers l'explorateur, qui interroge le cache serveur.
  const onSearch = (v: string) => { setInput(v); if (v.trim() && tab === 'dashboard') setTab('explorer'); };
  const live = c?.state === 'live';

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {inst && <StatusDot status={inst.status} />}
        {c?.haVersion && <span className="inline-flex rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted" data-testid="ha-version">{t('header.version', { version: c.haVersion })}</span>}
        <span className={`text-xs ${c ? connClass[c.state] : 'text-hud-muted'}`} role="status" data-testid="ha-conn">{c ? <><span aria-hidden="true">{live ? '● ' : '○ '}</span>{t(`connection.${c.state}`)}</> : t('loading')}</span>
        {c && <span className="text-xs text-hud-muted" data-testid="ha-count">{t('header.entities', { count: c.entities })}</span>}
        {!!c?.truncated && <span className="text-xs text-hud-warn">{t('header.truncated', { count: c.truncated })}</span>}
        <input type="search" className={`${inputClass} ml-auto w-64`} aria-label={t('search')} placeholder={t('search')} value={input} onChange={(e) => onSearch(e.target.value)} />
        <Button onClick={() => void ha.reload()}>{t('refresh')}</Button>
        {c?.error && !live && <p role="alert" className="w-full text-sm text-hud-danger">{errText(t, c.error)}</p>}
        {ha.error && <p role="alert" className="w-full text-sm text-hud-danger">{t('loadError')}</p>}
        {!ha.canAct && <p className="w-full text-xs text-hud-muted">{t('readOnlyHint')}</p>}
      </div>
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-hud-border">
        {TABS.map((k) => (
          <button key={k} role="tab" type="button" id={`ha-tab-${k}`} aria-selected={tab === k} aria-controls="ha-panel"
            className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>{t(`tabs.${k}`)}{k === 'updates' && updates.count > 0 && <span className="ml-1 rounded border border-hud-warn px-1 text-xs text-hud-warn" data-testid="ha-updates-badge">{updates.count}</span>}</button>))}
      </div>
      <div id="ha-panel" role="tabpanel" aria-labelledby={`ha-tab-${tab}`} className="min-h-0 flex-1 overflow-auto">
        {!ha.state ? <p className="text-sm text-hud-muted">{t('loading')}</p>
          : tab === 'dashboard' ? <Dashboard instanceId={instanceId} ha={ha} q={q} />
          : tab === 'explorer' ? <Explorer instanceId={instanceId} ha={ha} q={q} />
          : tab === 'updates' ? <UpdatesTab instanceId={instanceId} ha={ha} updates={updates} />
          : tab === 'system' ? <System instanceId={instanceId} ha={ha} />
          : tab === 'scenes' ? <Scenes instanceId={instanceId} ha={ha} q={q} />
          : <Security instanceId={instanceId} ha={ha} q={q} />}
      </div>
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:home-assistant');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  useWorkspaceHandoff(MODULE, (h) => { if (h.instanceId) setId(h.instanceId); });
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
