import { useTranslation } from 'react-i18next';
import { HudPanel } from '@ologicos/sdk';
import type { Snapshot } from '../useNetworkDevices';

const ok = (b: boolean) => (b ? 'text-hud-ok' : 'text-hud-danger');
const th = 'px-2 py-1 text-left text-xs font-normal text-hud-muted';
const td = 'px-2 py-1 tabular-nums';

/** Interfaces L3, tunnels, table de routage, NAT — alimentés par le jeu CLI « lent » (≈ 60 s). */
export default function Routing({ snapshot: s }: { snapshot: Snapshot }) {
  const { t } = useTranslation('mod:network-devices');
  const r = s.routing;
  if (!r) return <p className="text-sm text-hud-muted" data-testid="nd-routing-empty">{t('routing.unavailable')}</p>;
  return (
    <div className="flex flex-col gap-4" data-testid="nd-routing">
      <HudPanel title={t('routing.interfaces')}>
        <table className="w-full text-sm"><thead><tr><th className={th}>{t('routing.name')}</th><th className={th}>IPv4</th><th className={th}>IPv6</th><th className={th}>{t('routing.status')}</th></tr></thead>
          <tbody>{r.interfaces.map((i) => (
            <tr key={i.name} className="border-t border-hud-border/40" data-testid="nd-l3-row"><td className={td}>{i.name}</td><td className={td}>{i.ip ?? '—'}</td><td className={td}>{i.ipv6.join(', ') || '—'}</td>
              <td className={`${td} ${ok(i.up)}`}>{i.up ? t('port.state.up') : t(`routing.status_${i.status === 'administratively down' ? 'admin' : 'down'}`)}</td></tr>))}
          </tbody></table>
        {r.interfaces.length === 0 && <p className="text-sm text-hud-muted">{t('none')}</p>}
      </HudPanel>
      {s.identity.deviceType !== 'switch' && (
        <HudPanel title={t('routing.tunnels')}>
          {r.tunnels.length === 0 ? <p className="text-sm text-hud-muted">{t('routing.noTunnels')}</p> : (
            <table className="w-full text-sm"><thead><tr><th className={th}>{t('routing.name')}</th><th className={th}>{t('routing.mode')}</th><th className={th}>{t('routing.source')}</th><th className={th}>{t('routing.destination')}</th><th className={th}>{t('routing.status')}</th></tr></thead>
              <tbody>{r.tunnels.map((x) => (
                <tr key={x.name} className="border-t border-hud-border/40" data-testid="nd-tunnel-row"><td className={td}>{x.name}</td><td className={td}>{x.mode ?? '—'}</td><td className={td}>{x.source ?? '—'}</td><td className={td}>{x.destination ?? '—'}</td>
                  <td className={`${td} ${ok(x.up)}`}>{x.up ? t('port.state.up') : t('port.state.down')}</td></tr>))}</tbody></table>)}
        </HudPanel>)}
      {r.nat && (
        <HudPanel title={t('routing.nat')}>
          <p className="flex gap-6 text-sm tabular-nums" data-testid="nd-nat"><span>{t('routing.natActive')} <b>{r.nat.active ?? '—'}</b></span><span>{t('routing.natHits')} <b>{r.nat.hits ?? '—'}</b></span><span>{t('routing.natMisses')} <b>{r.nat.misses ?? '—'}</b></span></p>
        </HudPanel>)}
      <HudPanel title={t('routing.routes', { count: r.routes.length })}>
        <table className="w-full text-sm"><thead><tr><th className={th}>{t('routing.code')}</th><th className={th}>{t('routing.prefix')}</th><th className={th}>{t('routing.nextHop')}</th><th className={th}>{t('routing.iface')}</th><th className={th}>{t('routing.metric')}</th></tr></thead>
          <tbody>{r.routes.map((x, i) => (
            <tr key={`${x.prefix}-${i}`} className="border-t border-hud-border/40" data-testid="nd-route-row"><td className={td}>{x.code}</td><td className={td}>{x.prefix}</td><td className={td}>{x.nextHop ?? (x.connected ? t('routing.connected') : '—')}</td><td className={td}>{x.iface ?? '—'}</td><td className={td}>{x.distance !== null ? `${x.distance}/${x.metric}` : '—'}</td></tr>))}
          </tbody></table>
      </HudPanel>
    </div>
  );
}
