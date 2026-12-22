import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances } from '@ologicos/sdk';
import { fmtBytes, fmtNum, MODULE, useSnapshot } from './useImmich';

export interface WidgetProps { instanceId?: string; instanceIds?: string[]; mode: 'single' | 'aggregate'; compact?: boolean }

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t, i18n } = useTranslation('mod:immich');
  const { data: instances = [] } = useInstances(MODULE);
  const { snapshot, status } = useSnapshot(instanceId);
  const instance = instances.find((i) => i.id === instanceId);
  const pct = snapshot?.storage?.usagePct ?? null;
  return (
    <div className={`border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`} data-testid="immich-widget">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{instance?.name ?? t('widget.title')}</span>
        <StatusDot status={status} label={!compact} />
      </div>
      {snapshot?.stats && (
        <div className="mt-2 flex gap-4 tabular-nums text-hud-text">
          <span data-testid="immich-photos"><span className="hud-label mr-1">{t('widget.photos')}</span>{fmtNum(snapshot.stats.photos, i18n.language)}</span>
          <span><span className="hud-label mr-1">{t('widget.videos')}</span>{fmtNum(snapshot.stats.videos, i18n.language)}</span>
        </div>
      )}
      {snapshot?.storage && (
        <div className="mt-2">
          <div className="flex justify-between text-xs text-hud-muted"><span>{t('widget.storage')}</span><span>{fmtBytes(snapshot.storage.usedBytes, i18n.language)} / {fmtBytes(snapshot.storage.sizeBytes, i18n.language)}</span></div>
          <div className="mt-1 h-1.5 w-full rounded bg-hud-border" role="progressbar" aria-valuenow={pct ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={t('widget.storage')}>
            <div className={`h-full rounded ${(pct ?? 0) >= 90 ? 'bg-hud-danger' : (pct ?? 0) >= 75 ? 'bg-hud-warn' : 'bg-hud-ok'}`} style={{ width: `${Math.min(pct ?? 0, 100)}%` }} />
          </div>
        </div>
      )}
      {snapshot && !compact && (
        <div className="mt-2 text-xs text-hud-muted">
          {t('widget.jobs', { active: snapshot.jobTotals.active, waiting: snapshot.jobTotals.waiting })}
          {snapshot.jobTotals.failed > 0 && <span className="ml-2 text-hud-warn">{t('widget.failed', { count: snapshot.jobTotals.failed })}</span>}
        </div>
      )}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:immich');
  if (mode === 'aggregate') {
    return <div className="border border-hud-accent bg-hud-surface p-3 text-hud-primary">{t('widget.title')} — {t('widget.aggregate')} ({instanceIds?.length ?? 0})</div>;
  }
  return instanceId ? <Single instanceId={instanceId} compact={compact} /> : null;
}
