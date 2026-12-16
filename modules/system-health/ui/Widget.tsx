import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { gib, useMetrics } from './useMetrics';

function Card({ instanceId, compact = false }: { instanceId: string; compact?: boolean }) {
  const { t } = useTranslation('mod:system-health');
  const { data = [] } = useInstances('system-health');
  const inst = data.find((i) => i.id === instanceId);
  const { metrics: m, status } = useMetrics(instanceId);
  return (
    <div className={`flex flex-col gap-2 ${compact ? 'border-t border-hud-border/50 py-2 first:border-0' : 'h-full p-3'}`} data-testid="health-card">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} label={!compact} />
      </div>
      {m ? (
        <>
          <Meter label={t('cpu')} value={m.cpu.pct} warn={Number(inst?.config?.cpuWarn ?? 85)} />
          <Meter label={t('memory')} value={m.memory.pct} warn={Number(inst?.config?.memWarn ?? 90)} display={`${gib(m.memory.usedBytes)} / ${gib(m.memory.totalBytes)} ${t('unit.gib')}`} />
          <Meter label={`${t('disk')} ${m.disk.path}`} value={m.disk.pct ?? null} warn={Number(inst?.config?.diskWarn ?? 90)} display={m.disk.error ? t('diskError') : undefined} />
        </>
      ) : <p className="text-sm text-hud-muted">{t('waiting')}</p>}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  const { data = [] } = useInstances('system-health');
  if (mode === 'single' && instanceId) return <Card instanceId={instanceId} />;
  const list = data.filter((i) => i.enabled && (!instanceIds || instanceIds.includes(i.id)));
  return <div className="hud-instance-list h-full overflow-auto p-3">{list.map((i) => <Card key={i.id} instanceId={i.id} compact />)}</div>;
}
