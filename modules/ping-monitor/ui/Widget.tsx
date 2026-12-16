import { useTranslation } from 'react-i18next';
import { Sparkline, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { statusText, useTarget } from './useTarget';

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:ping-monitor');
  const { data = [] } = useInstances('ping-monitor');
  const inst = data.find((i) => i.id === instanceId);
  const { samples, status, stats, last } = useTarget(instanceId);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="ping-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      <p className={`text-3xl tabular-nums ${statusText[status]}`} data-testid="ping-latency">
        {last?.ok && last.latencyMs !== null ? <>{last.latencyMs}<span className="ml-1 text-sm text-hud-muted">{t('unit.ms')}</span></> : last ? t(`errors.${last.error ?? 'error'}`, { defaultValue: last.error ?? '' }) : '—'}
      </p>
      <Sparkline values={samples.map((s) => (s.ok ? s.latencyMs : null))} min={0} label={t('chart.latency')} className={statusText[status]} />
      <p className="text-xs text-hud-muted">{t('stats.uptime')} {stats.uptimePct === null ? '—' : `${stats.uptimePct} %`} · {t('stats.avg')} {stats.avgMs ?? '—'} {t('unit.ms')}</p>
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:ping-monitor');
  const { status, last } = useTarget(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="ping-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3">
        <span className="text-xs tabular-nums text-hud-muted">{last?.ok && last.latencyMs !== null ? `${last.latencyMs} ${t('unit.ms')}` : '—'}</span>
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:ping-monitor');
  const { data = [] } = useInstances('ping-monitor');
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  const down = list.filter((i) => i.status === 'down').length;
  return (
    <div className="flex h-full flex-col p-3">
      <p className="mb-1 text-xs text-hud-muted">{t('widget.summary', { count: list.length, down })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : <ul className="hud-instance-list min-h-0 flex-1 overflow-auto">{list.map((i) => <Row key={i.id} id={i.id} name={i.name} />)}</ul>}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} /> : <Aggregate ids={instanceIds} />;
}
