import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { UpdateBadge } from './components/UpdateBadge';
import { fmtUptime, useHost } from './useHost';
import FleetUpdates from './widgets/FleetUpdates';

function Single({ instanceId, compact }: { instanceId: string; compact?: boolean }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const { data = [] } = useInstances('linux-host-monitor');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: raw, updates, status } = useHost(instanceId);
  const s = raw?.os ? raw : null;
  const main = s?.disks[0];
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="lhm-widget">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium" data-testid="lhm-widget-host">{s?.hostname ?? inst?.name ?? '—'}</span><StatusDot status={status} /></div>
      <p className="truncate text-xs text-hud-muted" data-testid="lhm-widget-os">{s ? `${s.os.prettyName} · ${t('widget.uptime', { uptime: fmtUptime(s.uptimeSec, t) })}` : s === null && inst ? '' : ''}</p>
      {s ? (
        <div className="flex flex-col gap-1.5">
          <Meter label={t('meters.cpu')} value={s.cpu.usagePct} warn={90} />
          <Meter label={t('meters.ram')} value={s.mem.usedPct} warn={90} />
          {!compact && <Meter label={main ? t('meters.disk', { mount: main.mount }) : t('meters.diskNone')} value={main?.pct ?? null} warn={85} />}
        </div>) : <p className="text-sm text-hud-muted">—</p>}
      <UpdateBadge updates={updates} reboot={s?.rebootRequired === true} />
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, variant, compact }: WidgetProps) {
  if (variant === 'updates') return <FleetUpdates ids={instanceId ? [instanceId] : instanceIds} />;
  if (!instanceId) return null; // seul le modèle « mises à jour » a une vue agrégée
  return <Single instanceId={instanceId} compact={compact} />;
}
