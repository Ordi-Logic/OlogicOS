import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { fmtUptime, useWindowsHost, useWindowsUpdates } from './useWindows';

const badge = 'rounded border border-current px-1.5 py-0.5 text-xs';

function Single({ instanceId, compact }: { instanceId: string; compact?: boolean }) {
  const { t } = useTranslation('mod:windows');
  const { data = [] } = useInstances('windows');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useWindowsHost(instanceId);
  const sys = s?.disks?.find((d) => d.drive.toUpperCase() === 'C:');
  const stopped = s?.alertServices?.length ?? 0;
  const pending = useWindowsUpdates(instanceId).data?.updates.length ?? 0;
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="win-widget">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium" data-testid="win-widget-host">{s?.hostname ?? inst?.name ?? '—'}</span><StatusDot status={status} /></div>
      {s?.os ? (
        <>
          <p className="truncate text-xs text-hud-muted" data-testid="win-widget-os">{s.os.name ?? '—'} · {t('widget.uptime', { uptime: fmtUptime(s.uptimeSec, t) })}</p>
          <div className="flex flex-col gap-1.5">
            <Meter label={t('meters.cpu')} value={s.cpu.usagePct} warn={90} />
            <Meter label={t('meters.ram')} value={s.memory.usedPct} warn={90} />
            {!compact && sys && <Meter label={t('meters.systemDrive', { drive: sys.drive })} value={sys.usedPct} display={t('meters.free', { gb: sys.freeGb })} warn={85} />}
          </div>
          <span className="flex flex-wrap items-center gap-1.5">
            <span className={`${badge} text-hud-muted`} data-testid="win-widget-transport">{t(`transport.${s.transport}`)}</span>
            {stopped > 0 && <span role="status" className={`${badge} text-hud-danger`} data-testid="win-widget-services">{t('widget.stopped', { count: stopped })}</span>}
            {pending > 0 && <span role="status" className={`${badge} text-hud-warn`} data-testid="win-widget-updates">{t('widget.updates', { count: pending })}</span>}
            {s.rebootPending && <span role="status" className={`${badge} text-hud-warn`} data-testid="win-widget-reboot">{t('widget.reboot')}</span>}
          </span>
        </>) : <p className="text-sm text-hud-muted">—</p>}
    </div>
  );
}

export default function Widget({ instanceId, compact }: WidgetProps) {
  if (!instanceId) return null; // ModuleWidgetWrapper fournit toujours un instanceId ; pas de vue agrégée
  return <Single instanceId={instanceId} compact={compact} />;
}
