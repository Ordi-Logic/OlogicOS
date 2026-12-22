import { useTranslation } from 'react-i18next';
import { Meter, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { mainStore, statusText, useSnapshot, type Snapshot } from './useBackup';

function Compliance({ s }: { s: Snapshot | null }) {
  const { t } = useTranslation('mod:backup-monitor');
  if (!s?.summary) return <p className="text-2xl text-hud-muted">—</p>;
  const { total, healthy, warning, stale, failed, protected: prot } = s.summary;
  if (!stale && !failed) return <p className="text-2xl tabular-nums text-hud-ok" data-testid="backup-compliance">{t('widget.protectedAll', { count: prot, total })}</p>;
  return (
    <p className="text-lg tabular-nums" data-testid="backup-compliance">
      <span className="text-hud-ok">{t('widget.ok', { count: healthy + warning })}</span>
      {stale > 0 && <span className="text-hud-warn"> • {t('widget.stale', { count: stale })}</span>}
      {failed > 0 && <span className="text-hud-danger"> • {t('widget.failed', { count: failed })}</span>}
    </p>
  );
}

function Single({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:backup-monitor');
  const { data = [] } = useInstances('backup-monitor');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const ds = mainStore(s);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="backup-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      <Compliance s={s} />
      {ds && <Meter value={ds.usedPct} warn={85} label={`${ds.store} · ${t('widget.dedup', { factor: ds.dedupFactor ?? '—' })}`} />}
      <p className={`text-xs ${statusText[status]}`}>{s?.error ? t(`errors.${s.error}`, { defaultValue: s.error }) : <span className="text-hud-muted">{t('widget.lastSuccess', { time: s?.lastSuccessAt ? new Date(s.lastSuccessAt).toLocaleString(i18n.language) : '—' })}</span>}</p>
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:backup-monitor');
  const { snapshot: s } = useSnapshot(id);
  const bad = (s?.summary.stale ?? 0) + (s?.summary.failed ?? 0);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="backup-row">
      <span className="truncate text-sm">{name}</span>
      <span className={`text-xs tabular-nums ${bad ? 'text-hud-warn' : 'text-hud-ok'}`}>{s ? t('widget.protectedAll', { count: s.summary.protected, total: s.summary.total }) : '—'}</span>
    </li>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  const { t } = useTranslation('mod:backup-monitor');
  const { data = [] } = useInstances('backup-monitor');
  if (mode === 'single' && instanceId) return <Single instanceId={instanceId} />;
  const list = data.filter((i) => i.enabled && (!instanceIds || instanceIds.includes(i.id)));
  return (
    <div className="flex h-full flex-col p-3">
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : <ul className="hud-instance-list min-h-0 flex-1 overflow-auto" aria-label={t('title')}>{list.map((i) => <Row key={i.id} id={i.id} name={i.name} />)}</ul>}
    </div>
  );
}
