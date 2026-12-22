import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel } from '@ologicos/sdk';
import { errText, fmtBps, useLive, type Snapshot } from '../useOpnsense';

interface Arp { ip: string; mac: string; interface: string | null; hostname: string; manufacturer: string }
interface Lease { address: string; mac: string | null; hostname: string; expires: string | number | null; state: string | null }

export default function Interfaces({ instanceId, snapshot: s }: { instanceId: string; snapshot: Snapshot }) {
  const { t } = useTranslation('mod:opnsense');
  const [sub, setSub] = useState<'arp' | 'leases'>('leases');
  const arp = useLive<Arp[]>(sub === 'arp' ? instanceId : undefined, '/arp');
  const leases = useLive<Lease[]>(sub === 'leases' ? instanceId : undefined, '/leases');
  const cur = sub === 'arp' ? arp : leases;
  const th = (k: string, right = false) => <th className={`py-1 font-normal ${right ? 'text-right' : ''}`}>{k}</th>;
  return (
    <div className="flex flex-col gap-4">
      <HudPanel title={t('iface.title')}>
        <div className="overflow-auto">
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead><tr className="hud-label">{th(t('iface.name'))}{th(t('iface.status'))}{th(t('iface.ipv4'))}{th(t('iface.ipv6'))}{th(t('iface.rx'), true)}{th(t('iface.tx'), true)}{th(t('iface.errors'), true)}{th(t('iface.drops'), true)}</tr></thead>
            <tbody>{s.interfaces.map((i) => (
              <tr key={i.id} className="border-t border-hud-border/50">
                <td className="py-1">{i.descr} <span className="text-xs text-hud-muted">{i.device}</span></td>
                <td className={i.status === 'up' ? 'text-hud-ok' : 'text-hud-danger'}>{t(`iface.${i.status}`)}</td>
                <td className="text-xs">{i.ipv4.join(', ') || '—'}</td><td className="max-w-40 truncate text-xs">{i.ipv6.join(', ') || '—'}</td>
                <td className="text-right tabular-nums">{fmtBps(i.rxBps, t)}</td><td className="text-right tabular-nums">{fmtBps(i.txBps, t)}</td>
                <td className="text-right tabular-nums">{i.errIn + i.errOut}</td><td className="text-right tabular-nums">{i.drops}</td>
              </tr>))}</tbody>
          </table></div>
        </div>
      </HudPanel>
      <HudPanel title={t(`tabs.${sub}`)} actions={
        <span className="flex gap-1">
          <Button variant={sub === 'leases' ? 'primary' : 'ghost'} onClick={() => setSub('leases')}>{t('tabs.leases')}</Button>
          <Button variant={sub === 'arp' ? 'primary' : 'ghost'} onClick={() => setSub('arp')}>{t('tabs.arp')}</Button>
        </span>}>
        {cur.loading && <p className="text-sm text-hud-muted">{t('loading')}</p>}
        {cur.error && <p role="alert" className="text-sm text-hud-danger">{errText(t, cur.error)}</p>}
        {sub === 'arp' && arp.data && (arp.data.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="hud-label">{th(t('arp.ip'))}{th(t('arp.mac'))}{th(t('arp.interface'))}{th(t('arp.hostname'))}{th(t('arp.vendor'))}</tr></thead>
            <tbody>{arp.data.map((a) => <tr key={`${a.ip}${a.mac}`} className="border-t border-hud-border/50"><td className="py-1">{a.ip}</td><td>{a.mac}</td><td>{a.interface ?? '—'}</td><td>{a.hostname || '—'}</td><td className="text-hud-muted">{a.manufacturer || '—'}</td></tr>)}</tbody></table></div>))}
        {sub === 'leases' && leases.data && (leases.data.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="hud-label">{th(t('lease.address'))}{th(t('lease.mac'))}{th(t('lease.hostname'))}{th(t('lease.expires'))}{th(t('lease.state'))}</tr></thead>
            <tbody>{leases.data.map((l) => <tr key={`${l.address}${l.mac}`} className="border-t border-hud-border/50"><td className="py-1">{l.address}</td><td>{l.mac ?? '—'}</td><td>{l.hostname || '—'}</td><td className="text-hud-muted">{l.expires ?? '—'}</td><td>{l.state ?? '—'}</td></tr>)}</tbody></table></div>))}
      </HudPanel>
    </div>
  );
}
