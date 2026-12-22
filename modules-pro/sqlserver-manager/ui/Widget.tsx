import { useTranslation } from 'react-i18next';
import { Meter, Sparkline, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { MODULE, fmtNum, fmtRate, statusText, useSnapshot } from './useSqlServer';

function ReadOnlyBadge() {
  const { t } = useTranslation('mod:sqlserver-manager');
  return <span className="rounded border border-hud-ok px-1.5 py-0.5 text-[10px] font-medium text-hud-ok" data-testid="mssql-readonly">{t('readOnly.badge')}</span>;
}

function AlertBadge({ overdue, failed }: { overdue: number; failed: number }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  if (!overdue && !failed) return null;
  return (
    <p role="alert" className="flex flex-wrap gap-2 text-xs text-hud-warn" data-testid="mssql-badge">
      {overdue > 0 && <span>{t('widget.overdueBackups', { count: overdue })}</span>}
      {failed > 0 && <span>{t('widget.failedJobs', { count: failed })}</span>}
    </p>
  );
}

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, samples, readOnly, status } = useSnapshot(instanceId);
  const blocked = s?.blocking?.count ?? 0;
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="mssql-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <span className="flex items-center gap-2">{readOnly && <ReadOnlyBadge />}<StatusDot status={status} /></span>
      </div>
      <p className="truncate text-xs text-hud-muted">{s?.edition ?? '—'}{s?.productVersion ? ` · ${s.productVersion}` : ''}</p>
      <div className="flex items-end justify-between gap-2">
        <p className={`text-2xl tabular-nums ${s?.ple != null && s.alerts.some((a) => a.kind === 'ple-low') ? 'text-hud-warn' : statusText[status]}`} data-testid="mssql-ple">{fmtNum(s?.ple)}<span className="ml-1 text-sm text-hud-muted">{t('widget.ple')}</span></p>
        <p className="text-sm tabular-nums text-hud-muted" data-testid="mssql-batch">{fmtRate(s?.batchPerSec)} {t('widget.batchPerSec')}</p>
      </div>
      <Sparkline values={samples.map((x) => x.batchPerSec)} min={0} label={t('widget.batchPerSec')} height={24} className="text-hud-primary" />
      <Meter value={s?.memory?.pct ?? null} warn={95} label={t('stats.memory')} />
      <p className={`text-xs ${blocked > 0 ? 'text-hud-danger' : 'text-hud-muted'}`} data-testid="mssql-blocked">{t('widget.blocked', { count: blocked })}</p>
      <AlertBadge overdue={s?.databases.filter((d) => d.fullOverdue).length ?? 0} failed={s?.agent?.failed ?? 0} />
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const { snapshot: s, readOnly, status } = useSnapshot(id);
  const overdue = s?.databases.filter((d) => d.fullOverdue).length ?? 0;
  const failed = s?.agent?.failed ?? 0;
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="mssql-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{t('widget.ple')} {fmtNum(s?.ple)}</span>
        <span className={s?.blocking?.count ? 'text-hud-danger' : ''}>{t('widget.blocked', { count: s?.blocking?.count ?? 0 })}</span>
        {(overdue > 0 || failed > 0) && <span className="text-hud-warn">⚠ {overdue + failed}</span>}
        {readOnly && <ReadOnlyBadge />}
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const { data = [] } = useInstances(MODULE);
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
