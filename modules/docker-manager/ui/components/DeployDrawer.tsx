import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, useAppDeployer } from '@ologicos/sdk';
import { base, post, useAction, type DeployProgress, type Net } from '../useDocker';
import ContainerForm, { EMPTY_CONTAINER, toBody, type ContainerState } from '../deploy/ContainerForm';
import ComposeForm, { EMPTY_COMPOSE, composeBody, type ComposeState } from '../deploy/ComposeForm';
import DeployConsole from '../deploy/DeployConsole';

type Tab = 'container' | 'compose' | 'templates';
const TABS: Tab[] = ['container', 'compose', 'templates'];

/** Tiroir « + Déployer » : 3 onglets, puis console de progression en direct. */
export default function DeployDrawer({ instanceId, networks, onClose, onDeployed }: { instanceId: string; networks: Net[]; onClose: () => void; onDeployed: (p: DeployProgress) => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const [tab, setTab] = useState<Tab>('container');
  const [ctr, setCtr] = useState<ContainerState>(EMPTY_CONTAINER);
  const [cmp, setCmp] = useState<ComposeState>(EMPTY_COMPOSE);
  const [deployId, setDeployId] = useState<string | null>(null);
  const [result, setResult] = useState<DeployProgress | null>(null);
  const act = useAction();
  const catalog = useAppDeployer();
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);

  const start = (path: string, body: unknown) => void act.run(() => post<{ deployId: string }>(`${base(instanceId)}/${path}`, body)).then((r) => { if (r) { setResult(null); setDeployId(r.deployId); } });
  const finish = () => { if (result && result.phase === 'done' && result.ok !== false) onDeployed(result); onClose(); };
  return (
    <aside role="dialog" aria-modal="true" aria-label={t('deploy.title')} data-testid="dm-deploy-drawer" className="absolute inset-y-0 right-0 z-40 flex w-full max-w-2xl flex-col bg-hud-surface-strong backdrop-blur-md border-l border-hud-border shadow-hud-window">
      <header className="flex items-center justify-between gap-2 border-b border-hud-border px-4 py-2">
        <h3 className="text-hud-primary">{t('deploy.title')}</h3>
        <IconButton icon="x" label={t('deploy.close')} onClick={deployId && !result ? onClose : finish} data-testid="dm-deploy-close" />
      </header>
      {deployId ? (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <DeployConsole deployId={deployId} onFinished={setResult} onClose={() => (result ? (result.phase === 'done' && result.ok !== false ? finish() : setDeployId(null)) : onClose())} />
        </div>
      ) : (
        <>
          <div role="tablist" aria-label={t('deploy.title')} className="flex gap-1 border-b border-hud-border px-4">
            {TABS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} data-testid={`dm-deploy-tab-${k}`} onClick={() => setTab(k)}
                className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-hud-accent text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`deploy.tabs.${k}`)}</button>))}
          </div>
          <div role="tabpanel" className="min-h-0 flex-1 overflow-auto p-4">
            {tab === 'container' && <ContainerForm instanceId={instanceId} value={ctr} onChange={setCtr} networks={networks} busy={act.busy} error={act.error} onDeploy={() => start('containers/deploy', toBody(ctr))} />}
            {tab === 'compose' && <ComposeForm instanceId={instanceId} value={cmp} onChange={setCmp} busy={act.busy} error={act.error} onDeploy={() => start('stacks/deploy', composeBody(cmp))} />}
            {tab === 'templates' && (
              <div className="flex flex-col items-start gap-3 text-sm" data-testid="dm-templates">
                <p>{t(catalog ? 'deploy.catalogMoved' : 'deploy.catalogMissing')}</p>
                {catalog && <Button variant="primary" onClick={() => { catalog.open(); onClose(); }}>{t('deploy.openCatalog')}</Button>}
              </div>
            )}
          </div>
        </>)}
    </aside>
  );
}
