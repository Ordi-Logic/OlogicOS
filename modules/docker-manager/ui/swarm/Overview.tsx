import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { errText, post, useAction } from '../useDocker';
import { TypeConfirm, badge } from './common';
import { sbase, type SwarmInfo } from './useSwarm';
import Wizard from './Wizard';

export default function Overview({ instanceId, name, sw, canAct, onChanged }: { instanceId: string; name: string; sw: SwarmInfo | null; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const act = useAction();
  const [wizard, setWizard] = useState(false);
  const [initing, setIniting] = useState(false);
  const [adv, setAdv] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [force, setForce] = useState(false);
  const [rotate, setRotate] = useState<'worker' | 'manager' | null>(null);
  const active = !!sw?.active;
  const run = (fn: () => Promise<unknown>, after: () => void) => void act.run(fn, { success: true }).then((r) => { if (r) { after(); onChanged(); } });
  return (
    <div className="flex flex-col gap-3" data-testid="sw-overview">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`${badge} ${active ? (sw?.isManager ? 'text-hud-ok' : 'text-hud-accent') : 'text-hud-muted'}`} data-testid="sw-state">{active ? t(`swarm.role.${sw?.isManager ? 'manager' : 'worker'}`) : t('swarm.inactive')}</span>
        {active && sw?.clusterId && <span className="font-mono text-xs text-hud-muted" data-testid="sw-cluster">{sw.clusterId.slice(0, 12)}</span>}
        {active && sw?.nodeAddr && <span className="text-xs text-hud-muted">{sw.nodeAddr}</span>}
        {sw?.isManager && <span className="text-xs text-hud-muted">{t('swarm.counts', { nodes: sw.nodes ?? 0, managers: sw.managers ?? 0 })}</span>}
        {!!sw?.nodesDown && <span className={`${badge} text-hud-danger`}>{t('swarm.nodesDown', { count: sw.nodesDown })}</span>}
        {!!sw?.servicesDegraded && <span className={`${badge} text-hud-warn`}>{t('swarm.servicesDegraded', { count: sw.servicesDegraded })}</span>}
      </div>
      {!active && <p className="text-sm text-hud-muted">{t('swarm.notInSwarm')}</p>}
      {active && !sw?.isManager && <p className="text-sm text-hud-warn" data-testid="sw-worker-note">{t('swarm.workerNote', { managers: (sw?.remoteManagers ?? []).map((m) => m.addr).join(', ') || '—' })}</p>}
      {act.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, act.error)}</p>}
      <div className="flex flex-wrap gap-2">
        {(!active || sw?.isManager) && <Button data-testid="sw-form" disabled={!canAct} onClick={() => { act.clear(); setWizard(true); }}>{t('swarm.wizard.open')}</Button>}
        {!active && <Button data-testid="sw-init" disabled={!canAct} onClick={() => { act.clear(); setIniting(true); }}>{t('swarm.init.open')}</Button>}
        {sw?.isManager && <Button data-testid="sw-rotate-worker" disabled={!canAct} onClick={() => { act.clear(); setRotate('worker'); }}>{t('swarm.rotate.worker')}</Button>}
        {sw?.isManager && <Button data-testid="sw-rotate-manager" disabled={!canAct} onClick={() => { act.clear(); setRotate('manager'); }}>{t('swarm.rotate.manager')}</Button>}
        {sw?.isManager && <Button data-testid="sw-autolock" disabled={!canAct || act.busy} onClick={() => run(() => post(`${sbase(instanceId)}/autolock`, { enabled: !sw.autolock }), () => {})}>{sw.autolock ? t('swarm.autolock.off') : t('swarm.autolock.on')}</Button>}
        {active && <Button variant="danger" data-testid="sw-leave" disabled={!canAct} onClick={() => { act.clear(); setForce(false); setLeaving(true); }}>{t('swarm.leave.open')}</Button>}
      </div>
      <p className="text-xs text-hud-muted">{t('swarm.wizard.ports')}</p>
      {wizard && <Wizard instanceId={instanceId} onClose={() => setWizard(false)} onDone={onChanged} />}
      {initing && (
        <ConfirmDialog title={t('swarm.init.title')} warning={t('swarm.init.warning')} confirmLabel={t('swarm.init.confirm')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setIniting(false)}
          onConfirm={() => run(() => post(`${sbase(instanceId)}/init`, { advertiseAddr: adv.trim() || undefined }), () => setIniting(false))}>
          <label className="mb-3 flex flex-col gap-1 text-sm">{t('swarm.wizard.advertise')}
            <input data-testid="sw-init-adv" value={adv} onChange={(e) => setAdv(e.target.value)} placeholder="10.0.0.1:2377" className="rounded border border-hud-border bg-hud-surface px-2 py-1" autoComplete="off" />
          </label>
        </ConfirmDialog>)}
      {leaving && (
        <TypeConfirm title={t('swarm.leave.title')} warning={t('swarm.leave.warning')} expected={name} confirmLabel={t('swarm.leave.confirm')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setLeaving(false)}
          onConfirm={(typed) => run(() => post(`${sbase(instanceId)}/leave`, { confirm: typed, force }), () => setLeaving(false))}>
          <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />{t('swarm.leave.force')}</label>
        </TypeConfirm>)}
      {rotate && (
        <ConfirmDialog title={t('swarm.rotate.title', { kind: t(`swarm.role.${rotate}`) })} warning={t('swarm.rotate.warning')} confirmLabel={t('swarm.rotate.confirm')} busy={act.busy} error={act.error ? errText(t, act.error) : undefined} onCancel={() => setRotate(null)}
          onConfirm={() => run(() => post(`${sbase(instanceId)}/tokens/rotate`, { [rotate]: true }), () => setRotate(null))} />)}
    </div>
  );
}
