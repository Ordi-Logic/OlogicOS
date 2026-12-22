import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances } from '@ologicos/sdk';
import { healthClass, pctClass, useSnapshot, MODULE } from './useCeph';

export interface WidgetProps { instanceId?: string; instanceIds?: string[]; mode: 'single' | 'aggregate'; compact?: boolean }

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t } = useTranslation('mod:ceph');
  const { data: instances = [] } = useInstances(MODULE);
  const { snapshot, status } = useSnapshot(instanceId);
  const name = instances.find((i) => i.id === instanceId)?.name;
  return (
    <div className={`border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{t('widget.title')}{name ? ` — ${name}` : ''}</span>
        <StatusDot status={status} label={!compact} />
      </div>
      {snapshot && snapshot.status !== 'down' && (
        <div className="mt-1 flex flex-wrap gap-3 text-hud-muted">
          <span className={healthClass(snapshot.health)} data-testid="ceph-widget-health">{snapshot.health}</span>
          <span>{t('stats.osd')} {snapshot.osd?.up}/{snapshot.osd?.total}</span>
          <span className={pctClass(snapshot.capacity?.usedPct)}>{snapshot.capacity?.usedPct ?? '—'} %</span>
        </div>)}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:ceph');
  if (mode === 'aggregate') {
    return <div className="border border-hud-accent bg-hud-surface p-3 text-hud-primary">{t('widget.title')} — {t('widget.aggregate')} ({instanceIds?.length ?? 0})</div>;
  }
  return instanceId ? <Single instanceId={instanceId} compact={compact} /> : null;
}
