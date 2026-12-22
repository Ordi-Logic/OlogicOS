import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { base, errText, fmtPhone, post, useAction, type Did, type Snapshot } from '../useVoipms';

/** Cible de routage sélectionnée : « type:valeur » (comptes SIP du snapshot) ou renvoi vers un numéro. */
export default function Dids({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:voip-ms');
  const { run, busy, error } = useAction();
  const [pending, setPending] = useState<{ did: Did; type: string; value: string; phone: string } | null>(null);
  const label = (d: Did) => (d.routing.type === 'none' ? t('dids.none') : `${t(`dids.type.${d.routing.type}`, { defaultValue: d.routing.type })}${d.routing.value ? ` · ${d.routing.value}` : ''}`);

  const choose = (d: Did, v: string) => {
    if (v === '__fwd') setPending({ did: d, type: 'fwd', value: '', phone: '' });
    else { const [type, ...rest] = v.split(':'); setPending({ did: d, type, value: rest.join(':'), phone: '' }); }
  };
  const apply = async () => {
    if (!pending) return;
    const routing = pending.type === 'fwd' && pending.phone ? { type: 'fwd', phoneNumber: pending.phone } : { type: pending.type, value: pending.value };
    const r = await run(() => post(`${base(instanceId)}/did/routing`, { did: pending.did.did, routing }));
    if (r) { setPending(null); onChanged(); }
  };

  if (!snapshot.dids.length) return <p className="text-sm text-hud-muted">{t('dids.empty')}</p>;
  return (
    <div data-testid="voipms-dids">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-hud-muted"><tr><th className="py-1">{t('dids.number')}</th><th>{t('dids.label')}</th><th>{t('dids.sms')}</th><th>{t('dids.routing')}</th>{canAct && <th>{t('dids.change')}</th>}</tr></thead>
        <tbody>
          {snapshot.dids.map((d) => (
            <tr key={d.did} className="border-t border-hud-border/50" data-testid="voipms-did-row">
              <td className="py-1.5 tabular-nums text-hud-primary">{fmtPhone(d.did)}</td>
              <td className="truncate">{d.description || '—'}</td>
              <td className={d.smsEnabled ? 'text-hud-ok' : 'text-hud-muted'}>{d.smsEnabled ? t('dids.smsOn') : t('dids.smsOff')}</td>
              <td>{label(d)}</td>
              {canAct && (
                <td>
                  <select className={inputClass} aria-label={t('dids.changeFor', { did: fmtPhone(d.did) })} value="" onChange={(e) => e.target.value && choose(d, e.target.value)}>
                    <option value="">{t('dids.choose')}</option>
                    {snapshot.sip.map((a) => <option key={a.account} value={`account:${a.account}`}>{t('dids.type.account')} · {a.account}</option>)}
                    <option value="__fwd">{t('dids.forward')}</option>
                  </select>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p role="alert" className="mt-2 text-sm text-hud-danger">{errText(t, error)}</p>}
      {pending && (
        <div role="dialog" aria-modal="true" aria-label={t('dids.confirmTitle')} className="fixed inset-0 z-50 flex items-center justify-center bg-hud-bg/70 p-4">
          <div className="w-full max-w-md rounded-md border border-hud-accent bg-hud-surface p-4 shadow-hud-glow">
            <h3 className="mb-2 text-hud-primary">{t('dids.confirmTitle')}</h3>
            <p className="mb-3 text-sm">{t('dids.confirmText', { did: fmtPhone(pending.did.did), target: pending.type === 'fwd' ? t('dids.forward') : pending.value })}</p>
            {pending.type === 'fwd' && <input className={inputClass} value={pending.phone} onChange={(e) => setPending({ ...pending, phone: e.target.value })} placeholder="418 555 0199" aria-label={t('dids.forwardNumber')} inputMode="tel" />}
            <div className="mt-4 flex justify-end gap-2">
              <Button onClick={() => setPending(null)}>{t('cancel')}</Button>
              <Button variant="primary" disabled={busy || (pending.type === 'fwd' && !pending.phone.trim())} onClick={() => void apply()}>{t('dids.apply')}</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
