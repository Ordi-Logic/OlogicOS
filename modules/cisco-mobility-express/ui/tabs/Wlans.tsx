import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, useAction, type Snapshot, type Wlan } from '../useCme';

/** WLANs / SSID (interrupteur Enable/Disable en direct, VLAN, sécurité) et vue d'ensemble des radios (canaux / RRM). */
export default function Wlans({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onChanged: () => void }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const [target, setTarget] = useState<Wlan | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act = useAction();
  const disabling = target?.enabled === true;
  const apply = () => {
    if (!target) return;
    void act.run(() => post(`${base(instanceId)}/wlans/${target.id}/state`, { enabled: !target.enabled })).then((r) => {
      if (r) { setNote(t('wlans.done', { ssid: target.ssid })); setTarget(null); onChanged(); }
    });
  };
  const radios = snapshot.aps.filter((a) => a.status !== 'Disjoined').flatMap((a) => a.radios.map((r) => ({ ap: a.name, ...r })));
  return (
    <div className="flex flex-col gap-4" data-testid="cme-wlans">
      <HudPanel title={t('wlans.title')}>
        {snapshot.wlans.length === 0 ? <p className="text-sm text-hud-muted">{t('wlans.none')}</p> : (
          <div className="overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-hud-muted"><tr>{(['id', 'profile', 'ssid', 'vlan', 'security', 'clients', 'status'] as const).map((k) => <th key={k} scope="col" className="px-2 py-1 font-normal">{t(`wlans.${k}`)}</th>)}</tr></thead>
              <tbody>
                {snapshot.wlans.map((w) => (
                  <tr key={w.id} className="border-t border-hud-border/50" data-testid="cme-wlan-row" data-wlan={w.id}>
                    <td className="px-2 py-1.5 tabular-nums">{w.id}</td><td className="px-2 py-1.5">{w.profile}</td><td className="px-2 py-1.5">{w.ssid}</td>
                    <td className="px-2 py-1.5 tabular-nums" title={w.iface ?? undefined}>{w.vlan ?? w.iface ?? '—'}</td><td className="px-2 py-1.5">{w.security ?? '—'}</td><td className="px-2 py-1.5 tabular-nums">{w.clients}</td>
                    <td className="px-2 py-1.5">
                      <button type="button" role="switch" aria-checked={w.enabled} aria-label={t('wlans.toggle', { ssid: w.ssid })} data-testid="cme-wlan-switch" disabled={!canAct}
                        onClick={() => { setNote(null); setTarget(w); }}
                        className={`inline-flex items-center gap-2 rounded-full border px-2 py-0.5 text-xs disabled:cursor-not-allowed disabled:opacity-60 ${w.enabled ? 'border-hud-ok text-hud-ok' : 'border-hud-border text-hud-muted'}`}>
                        <span className={`inline-block h-2 w-2 rounded-full ${w.enabled ? 'bg-hud-ok' : 'bg-hud-muted'}`} aria-hidden="true" />{w.enabled ? t('wlans.enabled') : t('wlans.disabled')}
                      </button>
                    </td>
                  </tr>))}
              </tbody>
            </table>
          </div>)}
        {note && <p role="status" className="mt-2 text-sm text-hud-ok">{note}</p>}
      </HudPanel>
      <HudPanel title={t('wlans.radios')}>
        {radios.length === 0 ? <p className="text-sm text-hud-muted">{t('wlans.noRadios')}</p> : (
          <div className="overflow-auto">
            <table className="w-full text-left text-sm" data-testid="cme-radios">
              <thead className="text-xs text-hud-muted"><tr><th scope="col" className="px-2 py-1 font-normal">{t('clients.cols.ap')}</th><th scope="col" className="px-2 py-1 font-normal">{t('clients.cols.band')}</th><th scope="col" className="px-2 py-1 font-normal">{t('wlans.channel')}</th><th scope="col" className="px-2 py-1 font-normal">{t('wlans.txPower')}</th></tr></thead>
              <tbody>
                {radios.map((r) => (
                  <tr key={`${r.ap}-${r.slot}`} className="border-t border-hud-border/50" data-testid="cme-radio-row">
                    <td className="px-2 py-1.5">{r.ap}</td><td className="px-2 py-1.5">{r.band ? t(`band.${r.band}`) : '—'}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.channel ?? '—'}{r.channelAuto ? ` (${t('ap.auto')})` : ''}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.txDbm === null ? (r.txLevel === null ? '—' : t('ap.txLevel', { level: r.txLevel })) : t('ap.tx', { dbm: r.txDbm })}{r.txAuto ? ` (${t('ap.auto')})` : ''}</td>
                  </tr>))}
              </tbody>
            </table>
          </div>)}
      </HudPanel>
      {target && (
        <ConfirmDialog title={t(disabling ? 'wlans.disableTitle' : 'wlans.enableTitle', { ssid: target.ssid })} warning={t(disabling ? 'wlans.disableWarn' : 'wlans.enableWarn')} confirmLabel={t(disabling ? 'wlans.confirmDisable' : 'wlans.confirmEnable')}
          busy={act.busy} error={errText(t, act.error)} onCancel={() => setTarget(null)} onConfirm={apply} />)}
    </div>
  );
}
