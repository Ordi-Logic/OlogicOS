import { useTranslation } from 'react-i18next';
import { StatusDot } from '@ologicos/sdk';
import PortBadge from '../components/PortBadge';
import { displayName, isNew, type Host } from '../useScanner';

export default function Inventory({ hosts, rangeNames, onSelect }: { hosts: Host[]; rangeNames: Record<string, string>; onSelect: (h: Host) => void }) {
  const { t } = useTranslation('mod:network-scanner');
  const multi = Object.keys(rangeNames).length > 1;
  if (!hosts.length) return <p className="text-sm text-hud-muted" data-testid="inventory-empty">{t('host.none')}</p>;
  return (
    <table className="w-full text-left text-sm" data-testid="inventory">
      <thead className="text-xs text-hud-muted">
        <tr>
          <th className="px-2 py-1 font-normal">{t('host.ip')}</th><th className="px-2 py-1 font-normal">{t('host.name')}</th>
          <th className="px-2 py-1 font-normal">{t('host.mac')}</th><th className="px-2 py-1 font-normal">{t('host.latency')}</th>
          <th className="px-2 py-1 font-normal">{t('host.ports')}</th><th className="px-2 py-1 font-normal">{t('host.status')}</th>
        </tr>
      </thead>
      <tbody>
        {hosts.map((h) => (
          <tr key={`${h.instanceId}-${h.ip}`} className="cursor-pointer border-t border-hud-border/50 hover:bg-hud-accent/10" data-testid="host-row" tabIndex={0}
            onClick={() => onSelect(h)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(h); } }}>
            <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">
              <span className="inline-flex items-center gap-2"><StatusDot status={h.status === 'online' ? 'ok' : 'down'} label={false} />{h.ip}</span>
              {multi && <span className="block text-xs text-hud-muted">{rangeNames[h.instanceId] ?? ''}</span>}
            </td>
            <td className="px-2 py-1.5">{displayName(h) || <span className="text-hud-muted">—</span>}</td>
            <td className="px-2 py-1.5 text-xs">{h.macAddress ? <>{h.macAddress}{h.vendor && <span className="block text-hud-muted">{h.vendor}</span>}</> : <span className="text-hud-muted" title={h.macReason ? t(`host.macReasonHint.${h.macReason}`) : undefined}>{h.macReason ? t(`host.macReason.${h.macReason}`) : '—'}</span>}</td>
            <td className="px-2 py-1.5 tabular-nums">{h.latencyMs === null ? '—' : `${h.latencyMs} ms`}</td>
            <td className="px-2 py-1.5"><span className="flex flex-wrap gap-1">{h.openPorts.length ? h.openPorts.map((p) => <PortBadge key={p.port} p={p} />) : <span className="text-xs text-hud-muted">{t('host.noPorts')}</span>}</span></td>
            <td className="px-2 py-1.5 text-xs">
              <span className={h.isTrusted ? 'text-hud-ok' : 'text-hud-warn'}>{h.isTrusted ? t('host.trusted') : isNew(h) ? t('host.new') : t('host.untrusted')}</span>
              {h.status === 'offline' && <span className="block text-hud-muted">{t('host.offline')}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
