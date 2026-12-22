import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { MODULE, fmtBytes, fmtPct, fmtRate, hitClass, statusText, useSnapshot } from './useMysql';

function AlertBadge({ blocked, long }: { blocked: number; long: number }) {
  const { t } = useTranslation('mod:mysql-manager');
  if (!blocked && !long) return null;
  return (
    <p role="alert" className="flex flex-wrap gap-2 text-xs" data-testid="my-badge">
      {blocked > 0 && <span className="rounded border border-hud-danger px-1.5 py-0.5 text-hud-danger">{t('widget.blocked', { count: blocked })}</span>}
      {long > 0 && <span className="rounded border border-hud-warn px-1.5 py-0.5 text-hud-warn">{t('widget.longQueries', { count: long })}</span>}
    </p>
  );
}

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t } = useTranslation('mod:mysql-manager');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const c = s?.connections;
  const online = status === 'ok' || status === 'degraded';
  return (
    <div className={`flex h-full flex-col ${compact ? 'gap-1 p-2' : 'gap-2 p-3'}`} data-testid="my-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      <p className="flex items-center gap-2 truncate text-xs text-hud-muted">
        <span className={statusText[status]}>{online ? t('widget.online') : t('widget.offline')}</span>
        <span className="rounded border border-hud-border px-1.5 py-0.5 text-hud-text" data-testid="my-widget-engine">{s?.version ?? '—'}</span>
      </p>
      <Meter value={c?.usedPct ?? null} warn={80} label={t('widget.connections')} display={c ? `${c.connected ?? '—'} / ${c.max ?? '—'}` : '—'} />
      <div className="flex items-end justify-between gap-2">
        <p className="text-2xl tabular-nums" data-testid="my-widget-qps">{fmtRate(s?.perf.qps)}<span className="ml-1 text-sm text-hud-muted">{t('widget.qps')}</span></p>
        <p className={`text-lg tabular-nums ${hitClass(s?.innodb?.hitPct)}`} data-testid="my-widget-hit">{fmtPct(s?.innodb?.hitPct)}<span className="ml-1 text-xs text-hud-muted">{t('widget.hit')}</span></p>
      </div>
      <p className="text-sm tabular-nums text-hud-muted" data-testid="my-widget-size">{t('widget.size')} {fmtBytes(s?.totals.sizeBytes, t)}</p>
      <AlertBadge blocked={s?.blocking?.count ?? 0} long={s?.processes?.longRunning ?? 0} />
    </div>
  );
}

export default function Widget({ instanceId, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:mysql-manager');
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} compact={compact} /> : <p className="p-3 text-sm text-hud-muted">{t('empty')}</p>;
}
