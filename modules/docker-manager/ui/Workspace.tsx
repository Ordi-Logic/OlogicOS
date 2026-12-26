import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InstancePicker, StatusDot, useAuthRole, useInstances, useWorkspaceHandoff, type WorkspaceProps } from '@ologicos/sdk';
import InspectorDrawer from './components/InspectorDrawer';
import PruneDialog from './components/PruneDialog';
import AutoPruneDialog from './components/AutoPruneDialog';
import DeployDrawer from './components/DeployDrawer';
import EditDrawer from './components/EditDrawer';
import Containers from './tabs/Containers';
import Logs from './tabs/Logs';
import Resources from './tabs/Resources';
import Swarm from './tabs/Swarm';
import { MODULE, fmtBytes, useDocker, type Ctr } from './useDocker';

type Tab = 'containers' | 'logs' | 'resources' | 'swarm';
const TABS: Tab[] = ['containers', 'logs', 'resources', 'swarm'];
const badge = 'rounded border border-hud-accent px-2 py-0.5 text-xs text-hud-primary';

function Host({ instanceId, tab, setTab }: { instanceId: string; tab: Tab; setTab: (t: Tab) => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const host = typeof inst?.config?.host === 'string' ? (inst.config.host as string) : undefined; // liens de ports : hôte distant uniquement (socket local : pas de lien)
  const { snapshot, error, status, reload } = useDocker(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const [logTarget, setLogTarget] = useState<string | null>(null);
  const [logLive, setLogLive] = useState(false);
  const [inspected, setInspected] = useState<Ctr | null>(null);
  const [pruning, setPruning] = useState(false);
  const [autoPrune, setAutoPrune] = useState(false);
  const closeAutoPrune = useCallback(() => setAutoPrune(false), []); // stable : le dialogue ne reprend pas le focus à chaque collecte
  const [deploying, setDeploying] = useState(false);
  const [editing, setEditing] = useState<Ctr | null>(null);
  useEffect(() => { setLogTarget(null); setInspected(null); setEditing(null); }, [instanceId]);

  const e = snapshot?.engine;
  const openLogs = (c: Ctr, live = false) => { setLogTarget(c.name); setLogLive(live); setTab('logs'); };
  const unused = snapshot?.images.filter((i) => i.dangling).length ?? 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2" data-testid="dm-header">
        <StatusDot status={status} />
        {e && <>
          <span className={badge} data-testid="dm-badge-version">{t('header.version', { version: e.version ?? '—' })}</span>
          <span className={badge} data-testid="dm-badge-os">{e.os ?? '—'}{e.arch ? ` · ${e.arch}` : ''}</span>
          <span className={badge} data-testid="dm-badge-res">{t('header.resources', { cpus: e.cpus ?? '—', mem: fmtBytes(e.memTotal) })}</span></>}
        <span className="ml-auto flex gap-2">
          <Button data-testid="dm-deploy" disabled={!canAct || !snapshot || snapshot.status === 'down'} onClick={() => setDeploying(true)}>{t('deploy.button')}</Button>
          <Button data-testid="dm-prune" disabled={!canAct || !snapshot || snapshot.status === 'down'} onClick={() => setPruning(true)}>{t('header.prune')}{unused ? ` (${unused})` : ''}</Button>
          <Button data-testid="dm-autoprune" disabled={!canAct} onClick={() => setAutoPrune(true)}>{t('header.autoprune')}</Button>
        </span>
      </div>
      {error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      {snapshot?.status === 'down' && <p role="alert" data-testid="dm-down" className="rounded border border-hud-danger px-3 py-2 text-sm text-hud-danger">{t('header.unreachable', { reason: t(`errors.${snapshot.error ?? 'error'}`, { defaultValue: snapshot.error ?? 'error' }) })}</p>}
      {!snapshot ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
        <>
          <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-hud-border">
            {TABS.map((k) => (
              <button key={k} role="tab" type="button" id={`dm-tab-${k}`} aria-selected={tab === k} aria-controls="dm-panel-main" data-testid={`dm-tab-${k}`}
                className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`} onClick={() => setTab(k)}>
                {t(`tabs.${k}`)}{k === 'containers' && snapshot.counts?.unhealthy ? <span className="ml-1.5 text-xs tabular-nums text-hud-danger">{snapshot.counts.unhealthy}</span> : null}{k === 'swarm' && ((snapshot.swarm?.nodesDown ?? 0) + (snapshot.swarm?.servicesDegraded ?? 0)) > 0 ? <span className="ml-1.5 text-xs tabular-nums text-hud-warn" data-testid="dm-swarm-alert">{(snapshot.swarm?.nodesDown ?? 0) + (snapshot.swarm?.servicesDegraded ?? 0)}</span> : null}
              </button>))}
          </div>
          <div id="dm-panel-main" role="tabpanel" aria-labelledby={`dm-tab-${tab}`} className="flex min-h-0 flex-1 flex-col overflow-auto">
            {tab === 'containers' ? <Containers instanceId={instanceId} snapshot={snapshot} host={host} canAct={canAct} onLogs={openLogs} onInspect={setInspected} onEdit={setEditing} onChanged={() => void reload()} />
              : tab === 'logs' ? <Logs instanceId={instanceId} containers={snapshot.containers} target={logTarget} onTarget={(n) => setLogTarget(n || null)} autoLive={logLive} />
              : tab === 'swarm' ? <Swarm instanceId={instanceId} name={inst?.name ?? ''} sw={snapshot.swarm ?? null} canAct={canAct} onChanged={() => void reload()} />
              : <Resources instanceId={instanceId} snapshot={snapshot} canAct={canAct} onChanged={() => void reload()} />}
          </div>
        </>)}
      {inspected && <InspectorDrawer instanceId={instanceId} containerId={inspected.id} onClose={() => setInspected(null)} />}
      {deploying && snapshot && <DeployDrawer instanceId={instanceId} networks={snapshot.networks} onClose={() => setDeploying(false)} onDeployed={(p) => { setTab('containers'); void reload(); if (p.kind === 'stack' || p.kind === 'container') setLogTarget(null); }} />}
      {editing && snapshot && <EditDrawer key={editing.id} instanceId={instanceId} containerId={editing.id} networks={snapshot.networks} onClose={() => { setEditing(null); void reload(); }} />}
      {autoPrune && <AutoPruneDialog instanceId={instanceId} onClose={closeAutoPrune} />}
      {pruning && <PruneDialog instanceId={instanceId} onClose={() => setPruning(false)} onDone={() => void reload()} />}
    </div>
  );
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:docker-manager');
  const { data = [] } = useInstances(MODULE);
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [tab, setTab] = useState<Tab>('containers');
  useWorkspaceHandoff(MODULE, (h) => { if (h.instanceId) setId(h.instanceId); });
  const current = id && data.some((i) => i.id === id) ? id : data[0]?.id;
  return (
    <div className="relative flex h-full min-h-0 flex-col gap-3 p-4" data-testid="dm-workspace">
      <div className="flex items-center gap-3">
        <h2 className="text-hud-primary">{t('title')}</h2>
        <InstancePicker moduleId={MODULE} value={current} onChange={(v) => setId(v)} className="max-w-xs" />
      </div>
      {!current ? <p className="text-sm text-hud-muted">{t('empty')}</p> : <Host key={current} instanceId={current} tab={tab} setTab={setTab} />}
    </div>
  );
}
