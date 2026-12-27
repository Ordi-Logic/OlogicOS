import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import { errText, fmtBytes, post, useAction } from '../useDocker';
import { TypeConfirm, badge, row } from './common';
import { sbase, useSwarmList, type SwarmNode } from './useSwarm';

export default function Nodes({ instanceId, canAct, onChanged }: { instanceId: string; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const { items, error, loading, reload } = useSwarmList<SwarmNode>(instanceId, 'nodes', 'nodes');
  const act = useAction();
  const [del, setDel] = useState<SwarmNode | null>(null);
  const update = (n: SwarmNode, body: object) => void act.run(() => post(`${sbase(instanceId)}/nodes/${encodeURIComponent(n.id)}/update`, body), { success: true }).then((r) => { if (r) { void reload(); onChanged(); } });
  return (
    <div className="flex flex-col gap-2" data-testid="sw-nodes">
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {act.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
      {!loading && !error && items.length === 0 && <p className="text-sm text-hud-muted">{t('swarm.none')}</p>}
      {items.map((n) => (
        <div key={n.id} data-testid="sw-node" className={row}>
          <span className="font-medium text-hud-primary">{n.hostname ?? n.id.slice(0, 12)}</span>
          <span className={`${badge} ${n.role === 'manager' ? 'text-hud-accent' : 'text-hud-muted'}`}>{n.role ? t(`swarm.role.${n.role}`) : '—'}{n.leader ? ` · ${t('swarm.leader')}` : ''}</span>
          <span className={`${badge} ${n.state === 'ready' ? 'text-hud-ok' : 'text-hud-danger'}`}>{n.state ?? '—'}</span>
          <span className={`${badge} ${n.availability === 'active' ? 'text-hud-ok' : 'text-hud-warn'}`}>{n.availability ?? '—'}</span>
          <span className="text-xs text-hud-muted">{n.addr ?? ''}{n.engineVersion ? ` · ${n.engineVersion}` : ''}{n.cpus ? ` · ${t('header.resources', { cpus: n.cpus, mem: fmtBytes(n.memBytes) })}` : ''}</span>
          <span className="ml-auto flex flex-wrap gap-1">
            <Button className="px-2 py-0.5 text-xs" data-testid="sw-node-avail" disabled={!canAct || act.busy} onClick={() => update(n, { availability: n.availability === 'active' ? 'drain' : 'active' })}>{n.availability === 'active' ? t('swarm.node.drain') : t('swarm.node.activate')}</Button>
            <Button className="px-2 py-0.5 text-xs" data-testid="sw-node-role" disabled={!canAct || act.busy} onClick={() => update(n, { role: n.role === 'manager' ? 'worker' : 'manager' })}>{n.role === 'manager' ? t('swarm.node.demote') : t('swarm.node.promote')}</Button>
            <Button className="px-2 py-0.5 text-xs" variant="danger" data-testid="sw-node-remove" disabled={!canAct} onClick={() => { act.clear(); setDel(n); }}>{t('actions.remove')}</Button>
          </span>
        </div>))}
      {del && (
        <TypeConfirm title={t('swarm.node.removeTitle', { name: del.hostname })} warning={t('swarm.node.removeWarning')} expected={del.hostname ?? ''} confirmLabel={t('actions.remove')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined}
          onCancel={() => setDel(null)} onConfirm={(c) => void act.run(() => post(`${sbase(instanceId)}/nodes/${encodeURIComponent(del.id)}/remove`, { confirm: c }), { success: true }).then((r) => { if (r) { setDel(null); void reload(); onChanged(); } })} />)}
    </div>
  );
}
