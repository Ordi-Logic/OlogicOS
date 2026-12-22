import { useTranslation } from 'react-i18next';
import { Meter, Sparkline, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { MODULE, fmtRate, statusText, totalOps, useSnapshot } from './useMongo';

function ReadOnlyBadge() {
  const { t } = useTranslation('mod:mongodb-manager');
  return <span className="rounded border border-hud-ok px-1.5 py-0.5 text-[10px] font-medium text-hud-ok" data-testid="mongo-readonly">{t('readOnly.badge')}</span>;
}

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, samples, readOnly, status } = useSnapshot(instanceId);
  const rs = s?.replicaSet;
  const ops = totalOps(s?.ops);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="mongo-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <span className="flex items-center gap-2">{readOnly && <ReadOnlyBadge />}<StatusDot status={status} /></span>
      </div>
      <p className="text-xs text-hud-muted">{t('stats.version')} {s?.version ?? '—'}{s?.role ? ` · ${t(`role.${s.role}`, { defaultValue: s.role })}` : ''}</p>
      <p className={`text-2xl tabular-nums ${statusText[status]}`} data-testid="mongo-ops-total">{fmtRate(ops)}<span className="ml-1 text-sm text-hud-muted">{t('widget.opsPerSec')}</span></p>
      <Sparkline values={samples.map((x) => totalOps(x.ops))} min={0} label={t('widget.opsPerSec')} height={24} className="text-hud-primary" />
      <Meter value={s?.cache?.pct ?? null} warn={95} label={t('stats.cache')} />
      {rs && (
        <p className="text-xs text-hud-muted" data-testid="mongo-widget-rs">
          {t('widget.replicaSet', { name: rs.name ?? '—', up: rs.members.filter((m) => m.up).length, total: rs.members.length })}
          {rs.maxLagSec !== null && ` · ${t('overview.lag')} ${rs.maxLagSec} ${t('unit.sec')}`}
        </p>)}
      {s?.alerts?.length ? <p role="alert" className="text-xs text-hud-warn" data-testid="mongo-alert">{t('widget.alerts', { count: s.alerts.length })}</p> : null}
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const { snapshot: s, readOnly, status } = useSnapshot(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="mongo-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{fmtRate(totalOps(s?.ops))} {t('widget.opsPerSec')}</span>
        <span>{t('stats.cache')} {s?.cache?.pct ?? '—'} %</span>
        {readOnly && <ReadOnlyBadge />}
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:mongodb-manager');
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
