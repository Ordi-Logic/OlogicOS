import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { consolidate, fmtW, useAllSnapshots, useSnapshot, type Snapshot } from './useNetworkDevices';

const wanBadge = (s: Snapshot | null | undefined) => {
  if (!s || (s.identity.deviceType !== 'router' && !s.wan.length)) return null;
  const wanUp = s.wan.length ? s.wan.every((w) => w.up) : null;
  const tunnels = s.routing?.tunnels ?? [];
  return { wanUp, tunnelsDown: tunnels.filter((x) => !x.up).length, tunnels: tunnels.length };
};

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:network-devices');
  const { data = [] } = useInstances('network-devices');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const w = wanBadge(s);
  const pct = s?.poe?.budgetWatts && s.poe.usedWatts !== null ? (s.poe.usedWatts / s.poe.budgetWatts) * 100 : null;
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="nd-widget">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span><StatusDot status={status} /></div>
      <p className="truncate text-xs text-hud-muted">{s ? `${t(`deviceType.${s.identity.deviceType}`)} · ${s.identity.modelName}` : ''}</p>
      <p className="text-2xl tabular-nums text-hud-primary" data-testid="nd-widget-ports">{s ? `${s.totals.portsUp} / ${s.totals.portsTotal}` : '—'} <span className="text-xs text-hud-muted">{t('widget.activePorts')}</span></p>
      {s?.poe && <Meter value={pct} warn={90} label={t('stats.poe')} display={`${fmtW(s.poe.usedWatts)} / ${fmtW(s.poe.budgetWatts)}`} />}
      {s?.capabilities?.dhcpServer && s.dhcp && <p className={`text-xs ${s.dhcp.total > 0 && s.dhcp.allocated / s.dhcp.total >= 0.9 ? 'text-hud-warn' : 'text-hud-muted'}`} data-testid="nd-widget-dhcp">{t('widget.dhcp', { used: s.dhcp.allocated, total: s.dhcp.total })}</p>}
      {s?.neighbors && (s.capabilities?.lldp || s.capabilities?.cdp) && <p className="text-xs text-hud-muted" data-testid="nd-widget-neighbors">{t('widget.neighbors', { count: s.neighbors.count })}</p>}
      {w && (
        <p className="flex flex-wrap gap-3 text-xs" data-testid="nd-widget-wan">
          {w.wanUp !== null && <span className={w.wanUp ? 'text-hud-ok' : 'text-hud-danger'}>{t('widget.wan')} {w.wanUp ? t('port.state.up') : t('port.state.down')}</span>}
          {w.tunnels > 0 && <span className={w.tunnelsDown ? 'text-hud-warn' : 'text-hud-ok'}>{t('widget.tunnels', { up: w.tunnels - w.tunnelsDown, total: w.tunnels })}</span>}
        </p>)}
      {s?.alerts?.length ? <p role="alert" className="text-xs text-hud-warn" data-testid="nd-widget-alert">{t('widget.alerts', { count: s.alerts.length })}</p> : null}
    </div>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:network-devices');
  const { data = [] } = useInstances('network-devices');
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  const rows = useAllSnapshots(list.map((i) => ({ id: i.id, name: i.name })));
  const sum = consolidate(rows);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="nd-widget-all">
      <p className="text-xs text-hud-muted">{t('widget.summary', { online: sum.online, count: list.length })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <>
          <p className="text-2xl tabular-nums text-hud-primary" data-testid="nd-total-ports">{sum.portsUp} / {sum.portsTotal} <span className="text-xs text-hud-muted">{t('widget.activePorts')}</span></p>
          {sum.poeBudget !== null && <p className="text-xs text-hud-muted" data-testid="nd-total-poe">{t('stats.poe')} <b className="text-hud-text">{fmtW(sum.poeUsed)} / {fmtW(sum.poeBudget)}</b></p>}
          <ul className="hud-instance-list min-h-0 flex-1 overflow-auto">
            {list.map((i) => {
              const s = rows.find((r) => r.id === i.id)?.snapshot ?? null; const w = wanBadge(s);
              return (
                <li key={i.id} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="nd-row">
                  <span className="truncate text-sm">{i.name}</span>
                  <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
                    {w?.wanUp !== null && w?.wanUp !== undefined && <span className={w.wanUp ? 'text-hud-ok' : 'text-hud-danger'}>{t('widget.wan')}</span>}
                    {w && w.tunnels > 0 && <span className={w.tunnelsDown ? 'text-hud-warn' : 'text-hud-ok'}>{t('widget.tunnelsShort', { up: w.tunnels - w.tunnelsDown, total: w.tunnels })}</span>}
                    <span>{s ? `${s.totals.portsUp}/${s.totals.portsTotal}` : '—'}</span>
                    <StatusDot status={s?.status ?? i.status} label={false} />
                  </span>
                </li>);
            })}
          </ul>
        </>)}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  if (mode === 'aggregate' || !instanceId) return <Aggregate ids={instanceIds} />;
  return <Single instanceId={instanceId} />;
}
