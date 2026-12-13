import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { MODULE, cacheClass, fmtBytes, fmtPct, statusText, useSnapshot } from './usePostgres';

function AlertBadge({ blocked, long }: { blocked: number; long: number }) {
  const { t } = useTranslation('mod:postgres-manager');
  if (!blocked && !long) return null;
  return (
    <p role="alert" className="flex flex-wrap gap-2 text-xs" data-testid="pg-badge">
      {blocked > 0 && <span className="rounded border border-hud-danger px-1.5 py-0.5 text-hud-danger">{t('widget.blocked', { count: blocked })}</span>}
      {long > 0 && <span className="rounded border border-hud-warn px-1.5 py-0.5 text-hud-warn">{t('widget.longQueries', { count: long })}</span>}
    </p>
  );
}

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t } = useTranslation('mod:postgres-manager');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const c = s?.connections;
  const blocked = s?.blocking?.count ?? 0;
  const long = c?.longRunning ?? 0;
  const online = status === 'ok' || status === 'degraded';
  return (
    <div className={`flex h-full flex-col ${compact ? 'gap-1 p-2' : 'gap-2 p-3'}`} data-testid="pg-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      <p className="truncate text-xs text-hud-muted" data-testid="pg-widget-version">
        <span className={statusText[status]}>{online ? t('widget.online') : t('widget.offline')}</span>
        {` · ${s?.major != null ? t('widget.major', { major: s.major }) : '—'}${s?.role ? ` · ${t(`role.${s.role}`)}` : ''}`}
      </p>
      <Meter value={c?.usedPct ?? null} warn={80} label={t('widget.connections')} display={c ? `${c.active} / ${c.max ?? '—'}` : '—'} />
      <div className="flex items-end justify-between gap-2">
        <p className={`text-2xl tabular-nums ${cacheClass(s?.totals.cacheHitPct)}`} data-testid="pg-widget-cache">{fmtPct(s?.totals.cacheHitPct)}<span className="ml-1 text-sm text-hud-muted">{t('widget.cacheHit')}</span></p>
        <p className="text-sm tabular-nums text-hud-muted" data-testid="pg-widget-size">{fmtBytes(s?.totals.sizeBytes, t)}</p>
      </div>
      <AlertBadge blocked={blocked} long={long} />
    </div>
  );
}

export default function Widget({ instanceId, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:postgres-manager');
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} compact={compact} /> : <p className="p-3 text-sm text-hud-muted">{t('empty')}</p>;
}
