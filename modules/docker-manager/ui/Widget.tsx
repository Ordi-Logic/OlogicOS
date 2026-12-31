import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE, useDocker } from './useDocker';
import { TopContainers } from './widgets/TopContainers';

function Count({ label, value, tone, testId }: { label: string; value: number; tone: string; testId: string }) {
  return (
    <div className="flex flex-1 flex-col items-center rounded border border-hud-border px-2 py-1" data-testid={testId}>
      <span className={`text-lg font-semibold tabular-nums ${value > 0 ? tone : 'text-hud-muted'}`}>{value}</span>
      <span className="text-[11px] text-hud-muted">{label}</span>
    </div>
  );
}

function Single({ instanceId, compact }: { instanceId: string; compact?: boolean }) {
  const { t } = useTranslation('mod:docker-manager');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const open = useOpenWorkspace();
  const { snapshot: s, status } = useDocker(instanceId);
  const c = s?.counts;
  const cpus = s?.engine?.cpus || 1;
  const cpu = s?.usage ? Math.min(100, s.usage.cpuPct / cpus) : null;
  const mem = s?.usage && s.engine?.memTotal ? (s.usage.memUsed / s.engine.memTotal) * 100 : null;
  const offline = s?.status === 'down';
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="dm-widget">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="truncate text-left text-sm font-medium text-hud-primary hover:underline" data-testid="dm-widget-name" onClick={() => open(MODULE, { instanceId })}>{inst?.name ?? '—'}</button>
        <StatusDot status={status} />
      </div>
      <p className="truncate text-xs text-hud-muted" data-testid="dm-widget-engine">
        {offline ? t('widget.offline') : s?.engine ? `${t('widget.engine', { version: s.engine.version ?? '—' })} · ${t('widget.stacks', { count: s.stackCount })}` : ''}
      </p>
      {c ? (
        <>
          <div className="flex gap-2">
            <Count testId="dm-count-running" label={t('widget.running')} value={c.running} tone="text-hud-ok" />
            <Count testId="dm-count-stopped" label={t('widget.stopped')} value={c.exited + c.dead + c.created} tone="text-hud-warn" />
            <Count testId="dm-count-unhealthy" label={t('widget.unhealthy')} value={c.unhealthy + c.restarting} tone="text-hud-danger" />
          </div>
          {!compact && (
            <div className="flex flex-col gap-1.5">
              <Meter label={t('meters.cpu')} value={cpu} warn={85} />
              <Meter label={t('meters.ram')} value={mem} warn={85} />
            </div>)}
        </>) : <p className="text-sm text-hud-muted">—</p>}
    </div>
  );
}

export default function Widget({ instanceId, compact, variant }: WidgetProps) {
  if (!instanceId) return null; // ModuleWidgetWrapper fournit toujours un instanceId (mode single) ; pas de vue agrégée
  if (variant === 'top-cpu' || variant === 'top-mem') return <TopContainers instanceId={instanceId} kind={variant === 'top-cpu' ? 'cpu' : 'mem'} compact={compact} />;
  return <Single instanceId={instanceId} compact={compact} />;
}
