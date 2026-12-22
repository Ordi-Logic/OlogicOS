import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { poolTone, tempTone, useSnapshot } from './useTruenas';

function Single({ instanceId, compact }: { instanceId: string; compact?: boolean }) {
  const { t } = useTranslation('mod:truenas');
  const { data = [] } = useInstances('truenas');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const alerts = s?.alertCounts;
  const pools = compact ? (s?.pools ?? []).slice(0, 2) : (s?.pools ?? []);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="truenas-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium" data-testid="truenas-widget-host">{s?.system?.hostname ?? inst?.name ?? '—'}</span>
        <span className="flex items-center gap-2">
          {s?.system && <span className="rounded border border-hud-border px-1.5 text-xs text-hud-muted" data-testid="truenas-widget-flavor">{t(`flavor.${s.system.flavor}`)}</span>}
          <StatusDot status={status} />
        </span>
      </div>
      {s?.system?.version && <p className="truncate text-xs text-hud-muted">{s.system.version}</p>}
      {pools.length === 0 ? <p className="text-sm text-hud-muted">{t('widget.noPools')}</p> : (
        <ul className="flex min-h-0 flex-col gap-2 overflow-auto">
          {pools.map((p) => (
            <li key={p.name} data-testid="truenas-widget-pool">
              <div className="mb-0.5 flex items-center justify-between gap-2 text-xs">
                <span className="truncate">{p.name}</span>
                <span className={`rounded border px-1.5 ${poolTone(p.status)}`}>{t(`pool.status.${p.status}`, { defaultValue: p.status })}</span>
              </div>
              <Meter value={p.pct} warn={85} label={p.name} />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto flex items-center justify-between text-xs">
        <span className={tempTone(s?.maxTempC ?? null)} data-testid="truenas-widget-temp">{s?.maxTempC != null ? t('widget.maxTemp', { value: s.maxTempC }) : '—'}</span>
        <span className={alerts?.critical ? 'text-hud-danger' : alerts?.total ? 'text-hud-warn' : 'text-hud-muted'} data-testid="truenas-widget-alerts">
          {alerts?.total ? t('widget.alerts', { count: alerts.total }) : t('widget.noAlerts')}
        </span>
      </div>
    </div>
  );
}

export default function Widget({ instanceId, compact }: WidgetProps) {
  return instanceId ? <Single instanceId={instanceId} compact={compact} /> : null;
}
