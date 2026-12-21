import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useInstances } from '@ologicos/sdk';
import { MODULE, errText, post, useAction } from '../useDocker';
import { sbase } from './useSwarm';

interface JoinResult { instanceId: string; name: string; role: string; status: string; code?: string }
interface FormResult { ok: boolean; clusterId: string | null; managerAddr: string; results: JoinResult[] }

/** Assistant « former un swarm » : cette instance devient manager, les instances cochées la rejoignent (jetons gérés côté serveur). */
export default function Wizard({ instanceId, onClose, onDone }: { instanceId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('mod:docker-manager');
  const { data = [] } = useInstances(MODULE);
  const others = data.filter((i) => i.id !== instanceId);
  const [sel, setSel] = useState<Record<string, 'worker' | 'manager' | ''>>({});
  const [adv, setAdv] = useState('');
  const [autolock, setAutolock] = useState(false);
  const [result, setResult] = useState<FormResult | null>(null);
  const act = useAction();
  const joins = Object.entries(sel).filter(([, r]) => r).map(([id, role]) => ({ instanceId: id, role }));
  const submit = () => void act.run(() => post<FormResult>(`${sbase(instanceId)}/form`, { advertiseAddr: adv.trim() || undefined, autolock, joins })).then((r) => { if (r) { setResult(r); onDone(); } });
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-hud-bg/70 p-4" role="presentation" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="sw-wiz-title" data-testid="sw-wizard" className="hud-glass w-full max-w-lg rounded-lg border border-hud-border p-4 shadow-hud-window" onClick={(e) => e.stopPropagation()}>
        <h3 id="sw-wiz-title" className="mb-1 text-hud-primary">{t('swarm.wizard.title')}</h3>
        <p className="mb-3 text-sm text-hud-muted">{t('swarm.wizard.help')}</p>
        {!result ? (
          <>
            <label className="mb-3 flex flex-col gap-1 text-sm">{t('swarm.wizard.advertise')}
              <input data-testid="sw-wiz-adv" value={adv} onChange={(e) => setAdv(e.target.value)} placeholder="10.0.0.1:2377" className={inputClass} autoComplete="off" />
            </label>
            <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={autolock} onChange={(e) => setAutolock(e.target.checked)} />{t('swarm.wizard.autolock')}</label>
            <p className="mb-1 text-sm text-hud-text">{t('swarm.wizard.join')}</p>
            <ul className="mb-3 flex max-h-56 flex-col gap-1.5 overflow-auto">
              {others.length === 0 && <li className="text-sm text-hud-muted">{t('swarm.wizard.noOthers')}</li>}
              {others.map((i) => (
                <li key={i.id} data-testid="sw-wiz-inst" className="flex items-center gap-2 rounded border border-hud-border px-3 py-1.5 text-sm">
                  <span className="font-medium text-hud-primary">{i.name}</span>
                  <select aria-label={t('swarm.wizard.role', { name: i.name })} data-testid="sw-wiz-role" value={sel[i.id] ?? ''} onChange={(e) => setSel({ ...sel, [i.id]: e.target.value as 'worker' | 'manager' | '' })} className={`ml-auto ${inputClass}`}>
                    <option value="">{t('swarm.wizard.skip')}</option><option value="worker">{t('swarm.role.worker')}</option><option value="manager">{t('swarm.role.manager')}</option>
                  </select>
                </li>))}
            </ul>
            <p className="mb-3 text-xs text-hud-muted">{t('swarm.wizard.ports')}</p>
            {act.error && <p role="alert" className="mb-2 text-sm text-hud-danger">{errText(t, act.error)}</p>}
            <div className="flex justify-end gap-2">
              <Button onClick={onClose}>{t('cancel')}</Button>
              <Button data-testid="sw-wiz-submit" disabled={act.busy} onClick={submit}>{t('swarm.wizard.submit')}</Button>
            </div>
          </>
        ) : (
          <>
            <ul className="mb-3 flex flex-col gap-1.5" data-testid="sw-wiz-results">
              {result.results.map((r) => (
                <li key={r.instanceId} className="flex items-center gap-2 rounded border border-hud-border px-3 py-1.5 text-sm">
                  <span className="font-medium text-hud-primary">{r.name}</span><span className="text-xs text-hud-muted">{t(`swarm.role.${r.role}`)}</span>
                  <span className={`ml-auto text-xs ${r.status === 'failed' || r.status === 'other_swarm' ? 'text-hud-danger' : 'text-hud-ok'}`}>{t(`swarm.wizard.status.${r.status}`)}{r.code ? ` · ${errText(t, r.code)}` : ''}</span>
                </li>))}
            </ul>
            <div className="flex justify-end"><Button data-testid="sw-wiz-close" onClick={onClose}>{t('swarm.close')}</Button></div>
          </>)}
      </div>
    </div>
  );
}
