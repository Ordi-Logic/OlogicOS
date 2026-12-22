import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Nodes from '../swarm/Nodes';
import Overview from '../swarm/Overview';
import Resources from '../swarm/Resources';
import Services from '../swarm/Services';
import Stacks from '../swarm/Stacks';
import type { SwarmInfo } from '../swarm/useSwarm';

type Sub = 'overview' | 'nodes' | 'services' | 'stacks' | 'resources';
const SUBS: Sub[] = ['overview', 'nodes', 'services', 'stacks', 'resources'];

/** Onglet Swarm : vue dérivée d'une instance manager. Une instance non-manager ne voit que l'aperçu (adhésion / sortie). */
export default function Swarm({ instanceId, name, sw, canAct, onChanged }: { instanceId: string; name: string; sw: SwarmInfo | null; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const [sub, setSub] = useState<Sub>('overview');
  const manager = !!sw?.isManager;
  const current: Sub = manager ? sub : 'overview';
  return (
    <div className="flex flex-col gap-3" data-testid="dm-swarm">
      {manager && (
        <div role="tablist" aria-label={t('tabs.swarm')} className="flex flex-wrap gap-1">
          {SUBS.map((k) => (
            <button key={k} role="tab" type="button" aria-selected={current === k} data-testid={`sw-tab-${k}`} onClick={() => setSub(k)}
              className={`rounded px-3 py-1 text-sm ${current === k ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-muted hover:text-hud-text'}`}>{t(`swarm.tabs.${k}`)}</button>))}
        </div>)}
      {current === 'overview' && <Overview instanceId={instanceId} name={name} sw={sw} canAct={canAct} onChanged={onChanged} />}
      {current === 'nodes' && <Nodes instanceId={instanceId} canAct={canAct} onChanged={onChanged} />}
      {current === 'services' && <Services instanceId={instanceId} canAct={canAct} onChanged={onChanged} />}
      {current === 'stacks' && <Stacks instanceId={instanceId} canAct={canAct} onChanged={onChanged} />}
      {current === 'resources' && <Resources instanceId={instanceId} canAct={canAct} />}
    </div>
  );
}
