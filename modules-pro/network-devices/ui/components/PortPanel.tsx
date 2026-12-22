import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel, inputClass } from '@ologicos/sdk';
import { base, errText, fmtBps, fmtSpeed, fmtW, post, useAction, type Endpoint, type Model, type Port } from '../useNetworkDevices';
import ConfirmDialog from './ConfirmDialog';

type Act = 'enable' | 'disable' | 'vlan' | 'poe-cycle';

/** Panneau latéral : détails du port sélectionné + actions filtrées par les capacités du modèle ET du port. */
export default function PortPanel({ instanceId, port, model, canAct, cliEnabled, onChanged, hosts = [] }: {
  hosts?: Endpoint[]; instanceId: string; port: Port | null; model: Model | null; canAct: boolean; cliEnabled: boolean; onChanged: () => void;
}) {
  const { t } = useTranslation('mod:network-devices');
  const [confirm, setConfirm] = useState<Act | null>(null);
  const [vlan, setVlan] = useState('');
  const act = useAction();
  if (!port) return <HudPanel title={t('panel.title')}><p className="text-sm text-hud-muted" data-testid="nd-panel-empty">{t('panel.select')}</p></HudPanel>;

  const caps = model?.capabilities;
  const allowed = canAct && cliEnabled && !!caps;
  const canVlan = allowed && caps.supportsVlanConfig && port.l2;
  const canPoe = allowed && caps.supportsPoe && port.poe.supported;
  const vlanNum = Number(vlan);
  const vlanOk = /^\d{1,4}$/.test(vlan) && vlanNum >= 1 && vlanNum <= 4094;
  const disabled = port.state === 'disabled';
  const run = (a: Act) => act.run(() => post(`${base(instanceId)}/interface`, { interface: port.name, action: a, ...(a === 'vlan' ? { vlan: vlanNum } : {}) })).then((r) => { if (r) { setConfirm(null); onChanged(); } });
  const row = (k: string, v: string) => <div className="flex justify-between gap-3 text-sm"><dt className="text-hud-muted">{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>;

  return (
    <HudPanel title={t('panel.portTitle', { port: port.name })}>
      <div className="flex flex-col gap-3" data-testid="nd-panel">
        <dl className="flex flex-col gap-1">
          {row(t('panel.state'), t(`port.state.${port.state}`))}
          {row(t('panel.role'), t(`role.${port.role}`))}
          {row(t('panel.speed'), fmtSpeed(port.speedMbps))}
          {port.l2 && row(t('panel.vlan'), port.vlan === null ? '—' : String(port.vlan))}
          {row(t('panel.rx'), fmtBps(port.rxBps))}
          {row(t('panel.tx'), fmtBps(port.txBps))}
          {port.alias && row(t('panel.alias'), port.alias)}
          {port.poe.supported && row(t('panel.poe'), `${port.poe.oper ?? '—'}${port.poe.watts !== null && port.poe.watts !== undefined ? ` · ${fmtW(port.poe.watts)}` : ''}`)}
        </dl>
        {port.state === 'up' && hosts.length > 0 && (
          <ul className="flex flex-col gap-1 border-t border-hud-border pt-2 text-xs" data-testid="nd-port-hosts" aria-label={t('panel.hosts')}>
            {hosts.slice(0, 8).map((h) => (
              <li key={h.mac} className="flex flex-col"><span className="tabular-nums text-hud-text">{h.ip ?? '—'}{h.hostname ? ` · ${h.hostname}` : ''}</span><span className="text-hud-muted">{h.mac}{h.vendor ? ` · ${h.vendor}` : ''}{h.dhcp ? ` · ${t(`dhcp.type.${h.dhcp.type}`)}` : ''}</span></li>))}
          </ul>)}
        {!canAct && <p className="text-xs text-hud-muted">{t('panel.readOnly')}</p>}
        {canAct && !cliEnabled && <p className="text-xs text-hud-muted" data-testid="nd-snmp-only">{t('panel.snmpOnly')}</p>}
        {allowed && (
          <div className="flex flex-col gap-2 border-t border-hud-border pt-3" data-testid="nd-actions">
            <Button data-testid="nd-toggle" onClick={() => setConfirm(disabled ? 'enable' : 'disable')}>{disabled ? t('actions.enable') : t('actions.disable')}</Button>
            {canVlan && (
              <div className="flex gap-2">
                <input aria-label={t('actions.vlanId')} data-testid="nd-vlan-input" className={`${inputClass} !w-24`} inputMode="numeric" placeholder={t('actions.vlanId')} value={vlan} onChange={(e) => setVlan(e.target.value)} aria-invalid={vlan !== '' && !vlanOk} />
                <Button data-testid="nd-vlan-btn" disabled={!vlanOk} onClick={() => setConfirm('vlan')}>{t('actions.setVlan')}</Button>
              </div>)}
            {canPoe && <Button data-testid="nd-poe-btn" onClick={() => setConfirm('poe-cycle')}>{t('actions.poeCycle')}</Button>}
          </div>)}
        {act.error && !confirm && <p role="alert" className="text-xs text-hud-danger">{errText(t, act.error)}</p>}
      </div>
      {confirm && (
        <ConfirmDialog title={t('actions.confirmTitle', { action: t(`actions.name.${confirm}`), port: port.name })} warning={t(`actions.warn.${confirm}`, { vlan: vlanNum })}
          confirmLabel={t('actions.confirm')} busy={act.busy} error={errText(t, act.error)} onCancel={() => setConfirm(null)} onConfirm={() => void run(confirm)} />)}
    </HudPanel>
  );
}
