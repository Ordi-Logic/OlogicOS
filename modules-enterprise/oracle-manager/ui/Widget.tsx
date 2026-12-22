import { useTranslation } from 'react-i18next';
import { Meter, Sparkline, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { MODULE, fmtNum, fmtRate, statusText, useSnapshot } from './useOracle';

function ReadOnlyBadge() {
  const { t } = useTranslation('mod:oracle-manager');
  return <span className="rounded border border-hud-ok px-1.5 py-0.5 text-[10px] font-medium text-hud-ok" data-testid="ora-readonly">{t('readOnly.badge')}</span>;
}

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:oracle-manager');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, samples, readOnly, status } = useSnapshot(instanceId);
  const blocked = s?.blocking?.count ?? 0;
  const full = s?.alerts.filter((a) => a.kind === 'tablespace-full').length ?? 0;
  const maxTs = s?.tablespaces.reduce((a, x) => Math.max(a, x.usedPct ?? 0), 0) ?? null;
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="ora-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <span className="flex items-center gap-2">{readOnly && <ReadOnlyBadge />}<StatusDot status={status} /></span>
      </div>
      <p className="truncate text-xs text-hud-muted">{s?.dbName ?? '—'}{s?.version ? ` · ${s.version}` : ''}</p>
      <div className="flex items-end justify-between gap-2">
        <p className={`text-2xl tabular-nums ${statusText[status]}`} data-testid="ora-sessions">{fmtNum(s?.sessions?.total)}<span className="ml-1 text-sm text-hud-muted">{t('widget.sessions')}</span></p>
        <p className="text-sm tabular-nums text-hud-muted" data-testid="ora-tps">{fmtRate(s?.metrics?.tps)} {t('widget.tps')}</p>
      </div>
      <Sparkline values={samples.map((x) => x.tps)} min={0} label={t('widget.tps')} height={24} className="text-hud-primary" />
      <Meter value={maxTs} warn={90} label={t('widget.tablespace')} />
      <p className={`text-xs ${blocked > 0 ? 'text-hud-danger' : 'text-hud-muted'}`} data-testid="ora-blocked">{t('widget.blocked', { count: blocked })}</p>
      {full > 0 && <p role="alert" className="text-xs text-hud-warn" data-testid="ora-badge">{t('widget.tablespaceFull', { count: full })}</p>}
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:oracle-manager');
  const { snapshot: s, readOnly, status } = useSnapshot(id);
  const full = s?.alerts.filter((a) => a.kind === 'tablespace-full').length ?? 0;
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="ora-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{t('widget.sessions')} {fmtNum(s?.sessions?.total)}</span>
        <span className={s?.blocking?.count ? 'text-hud-danger' : ''}>{t('widget.blocked', { count: s?.blocking?.count ?? 0 })}</span>
        {full > 0 && <span className="text-hud-warn">⚠ {full}</span>}
        {readOnly && <ReadOnlyBadge />}
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:oracle-manager');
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
