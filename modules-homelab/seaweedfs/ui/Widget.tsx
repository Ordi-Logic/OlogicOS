import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances } from '@ologicos/sdk';
import { base, usePolled, type Snapshot } from './api';

export interface WidgetProps { instanceId?: string; instanceIds?: string[]; mode: 'single' | 'aggregate'; compact?: boolean }

export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:seaweedfs');
  const { data: instances = [] } = useInstances('seaweedfs');
  const { data: st } = usePolled<Snapshot>(mode === 'single' && instanceId ? `${base}/status?instanceId=${encodeURIComponent(instanceId)}` : null, 30_000);
  if (mode === 'aggregate') {
    const mine = instances.filter((i) => instanceIds?.includes(i.id));
    return <div className="border border-hud-accent bg-hud-surface p-3 text-sm text-hud-primary">{t('widget.title')} — {t('widget.aggregate')} ({mine.length}) · {mine.filter((i) => i.status === 'ok').length} {t('widget.healthy')}</div>;
  }
  const instance = instances.find((i) => i.id === instanceId);
  return (
    <div className={`border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{t('widget.title')}{instance ? ` — ${instance.name}` : ''}</span>
        {instance && <StatusDot status={instance.status} label={!compact} />}
      </div>
      {st && !compact && (
        <dl className="mt-2 grid grid-cols-3 gap-2 text-xs text-hud-muted">
          <div><dt>{t('status.nodes')}</dt><dd className="text-hud-primary">{st.topology?.nodes.length ?? '—'}</dd></div>
          <div><dt>{t('status.volumes')}</dt><dd className="text-hud-primary">{st.volumes?.distinct ?? '—'}</dd></div>
          <div><dt>{t('status.used')}</dt><dd className={(st.usedPct ?? 0) >= 80 ? 'text-hud-warn' : 'text-hud-primary'}>{st.usedPct ?? '—'}%</dd></div>
        </dl>
      )}
    </div>
  );
}
