import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { fmtUptime, toneText, updateTone, useHost, type Updates } from './useHost';

export function UpdateBadge({ updates, reboot }: { updates: Updates | null; reboot: boolean }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const tone = updateTone(updates);
  const label = !updates || updates.manager === null ? t('widget.updatesUnknown')
    : updates.total === 0 ? t('widget.upToDate')
    : (updates.security ?? 0) > 0 ? t('widget.updatesSecurity', { count: updates.total, security: updates.security })
    : t('widget.updates', { count: updates.total });
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span data-testid="lhm-updates-badge" data-tone={tone} className={`rounded border border-current px-1.5 py-0.5 text-xs ${toneText[tone]}`}>{label}</span>
      {reboot && <span data-testid="lhm-reboot-badge" role="status" className="rounded border border-current px-1.5 py-0.5 text-xs text-hud-warn">{t('widget.reboot')}</span>}
    </span>
  );
}

function Single({ instanceId, compact }: { instanceId: string; compact?: boolean }) {
  const { t } = useTranslation('mod:linux-host-monitor');
  const { data = [] } = useInstances('linux-host-monitor');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, updates, status } = useHost(instanceId);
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

export default function Widget({ instanceId, compact }: WidgetProps) {
  if (!instanceId) return null; // ModuleWidgetWrapper fournit toujours un instanceId (mode single) ; pas de vue agrégée
  return <Single instanceId={instanceId} compact={compact} />;
}
