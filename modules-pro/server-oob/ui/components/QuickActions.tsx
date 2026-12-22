import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { base, errText, post, useAction, type Snapshot } from '../useServerOob';
import ConfirmDialog from './ConfirmDialog';

export const POWER_ACTIONS = ['On', 'GracefulShutdown', 'ForceRestart', 'PowerCycle', 'ForceOff'] as const;
type PowerAction = (typeof POWER_ACTIONS)[number];

/** Actions rapides : alimentation (confirmation obligatoire) et LED d'identification. */
export default function QuickActions({ instanceId, snapshot, onChanged }: { instanceId: string; snapshot: Snapshot | null; onChanged: () => void }) {
  const { t } = useTranslation('mod:server-oob');
  const [action, setAction] = useState<PowerAction>('GracefulShutdown');
  const [confirm, setConfirm] = useState(false);
  const power = useAction(); const led = useAction();
  const ledOn = snapshot?.ledOn === true;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="oob-quick">
      <select aria-label={t('actions.powerAction')} className={`${inputClass} !w-auto`} value={action} onChange={(e) => setAction(e.target.value as PowerAction)}>
        {POWER_ACTIONS.map((a) => <option key={a} value={a}>{t(`actions.power.${a}`)}</option>)}
      </select>
      <Button data-testid="oob-power-btn" onClick={() => setConfirm(true)}>{t('actions.apply')}</Button>
      <Button data-testid="oob-led-btn" aria-pressed={ledOn} disabled={led.busy} onClick={() => void led.run(() => post(`${base(instanceId)}/led`, { on: !ledOn })).then(onChanged)}>
        {ledOn ? t('actions.ledOff') : t('actions.ledOn')}
      </Button>
      {led.error && <span role="alert" className="text-xs text-hud-danger">{errText(t, led.error)}</span>}
      {confirm && (
        <ConfirmDialog
          title={t('actions.confirmTitle', { action: t(`actions.power.${action}`) })}
          warning={t(`actions.warn.${action}`)} confirmLabel={t('actions.confirm')} busy={power.busy} error={errText(t, power.error)}
          onCancel={() => setConfirm(false)}
          onConfirm={() => void power.run(() => post(`${base(instanceId)}/power`, { action })).then((r) => { if (r) { setConfirm(false); onChanged(); } })} />)}
    </div>
  );
}
