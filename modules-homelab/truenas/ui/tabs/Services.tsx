import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, useAction, type Share, type Snapshot } from '../useTruenas';

const CONTROLLED = ['cifs', 'nfs', 'iscsitarget', 'ssh', 'smartd'];
type Act = 'start' | 'stop' | 'restart';

function Shares({ title, shares }: { title: string; shares: Share[] }) {
  const { t } = useTranslation('mod:truenas');
  return (
    <section>
      <h3 className="mb-1 text-hud-primary">{title}</h3>
      {shares.length === 0 ? <p className="text-sm text-hud-muted">{t('services.noShares')}</p> : (
        <ul className="text-sm">
          {shares.map((s, i) => (
            <li key={`${s.id}-${i}`} className="flex justify-between gap-2 border-t border-hud-border/40 py-1" data-testid="truenas-share">
              <span className="truncate">{s.name ?? s.path}</span>
              <span className="truncate text-xs text-hud-muted">{s.path}{s.enabled ? '' : ` · ${t('services.disabled')}`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function Services({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot | null; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:truenas');
  const { run, busy, error } = useAction();
  const [pending, setPending] = useState<{ service: string; action: Act } | null>(null);
  const apply = async () => {
    if (!pending) return;
    const r = await run(() => post(`${base(instanceId)}/services/${pending.service}/action`, { action: pending.action }));
    setPending(null);
    if (r) onChanged();
  };
  const toggleAuto = async (service: string, enable: boolean) => { await run(() => post(`${base(instanceId)}/services/${service}/enable`, { enable })); onChanged(); };
  const services = (snapshot?.services ?? []).filter((s) => CONTROLLED.includes(s.name));
  return (
    <div className="flex flex-col gap-5">
      <section>
        <h3 className="mb-1 text-hud-primary">{t('services.title')}</h3>
        {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
        <ul>
          {services.map((s) => (
            <li key={s.name} className="flex flex-wrap items-center justify-between gap-2 border-t border-hud-border/40 py-1.5 text-sm" data-testid="truenas-service">
              <span>{s.name}</span>
              <span className="flex items-center gap-3">
                <span className={s.state === 'RUNNING' ? 'text-hud-ok' : 'text-hud-muted'}>{t(`services.${s.state}`, { defaultValue: s.state })}</span>
                {canAct && (<>
                  <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => void toggleAuto(s.name, e.target.checked)} />{t('services.autostart')}</label>
                  {(['start', 'stop', 'restart'] as Act[]).map((a) => <Button key={a} disabled={busy} onClick={() => setPending({ service: s.name, action: a })}>{t(`services.${a}`)}</Button>)}
                </>)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Shares title={t('services.smb')} shares={snapshot?.shares.smb ?? []} />
        <Shares title={t('services.nfs')} shares={snapshot?.shares.nfs ?? []} />
      </div>
      {pending && (
        <ConfirmDialog title={t('services.confirmTitle')} warning={t('services.confirmBody', { action: t(`services.${pending.action}`), service: pending.service })}
          confirmLabel={t(`services.${pending.action}`)} busy={busy} onConfirm={() => void apply()} onCancel={() => setPending(null)}>
          {pending.service === 'ssh' && pending.action !== 'start' && <p className="text-sm text-hud-warn">{t('services.confirmSsh')}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
