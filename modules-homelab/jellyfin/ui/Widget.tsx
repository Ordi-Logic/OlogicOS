import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import type { TFunction } from 'i18next';
import { fmtMbps, mediaLabel, statusText, useSnapshot, type Snapshot } from './useJellyfin';

const SHOWN = 3;

function summary(t: TFunction<'mod:jellyfin'>, c: Snapshot['counts']) {
  const direct = c.directPlay + c.directStream;
  return [t('widget.streams', { count: c.total }), [t('widget.direct', { count: direct }), c.transcodeHw ? t('widget.hw', { count: c.transcodeHw }) : '', c.transcodeCpu ? t('widget.cpu', { count: c.transcodeCpu }) : ''].filter(Boolean).join(' / ')].join(' • ');
}

function Single({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:jellyfin');
  const { data = [] } = useInstances('jellyfin');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot, status } = useSnapshot(instanceId);
  const sessions = snapshot?.sessions ?? [];
  const shown = sessions.slice(0, SHOWN);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="jellyfin-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <span className="flex items-center gap-2">
          {snapshot?.server.version && <span className="text-xs text-hud-muted" data-testid="jellyfin-widget-version">{snapshot.server.version}</span>}
          <StatusDot status={status} />
        </span>
      </div>
      <p className={`text-sm ${statusText[status]}`} data-testid="jellyfin-widget-summary">
        {status === 'down' ? t('widget.offline') : snapshot ? (snapshot.counts.total ? summary(t, snapshot.counts) : t('widget.noStreams')) : '—'}
      </p>
      <p className="text-xs text-hud-muted" data-testid="jellyfin-widget-bandwidth">{t('header.bandwidth')} {fmtMbps(snapshot?.bandwidth.totalMbps, i18n.language)}</p>
      <ul className="min-h-0 flex-1 overflow-auto">
        {shown.map((s) => (
          <li key={s.id ?? s.user} className="border-t border-hud-border/50 py-1 first:border-0" data-testid="jellyfin-widget-session">
            <div className="flex justify-between gap-2 text-xs"><span className="truncate text-hud-primary">{s.user}</span><span className="truncate text-hud-muted">{mediaLabel(s)}</span></div>
            <div role="progressbar" aria-label={t('now.progress', { title: s.title ?? '' })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.progressPct ?? 0} className="mt-1 h-1 overflow-hidden rounded-full bg-hud-border/60">
              <div className="h-full rounded-full bg-hud-accent" style={{ width: `${s.progressPct ?? 0}%` }} />
            </div>
          </li>
        ))}
        {sessions.length > SHOWN && <li className="pt-1 text-xs text-hud-muted">{t('widget.more', { count: sessions.length - SHOWN })}</li>}
      </ul>
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:jellyfin');
  const { snapshot: s, status } = useSnapshot(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="jellyfin-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{s ? t('widget.streams', { count: s.counts.total }) : '—'}</span>
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:jellyfin');
  const { data = [] } = useInstances('jellyfin');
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
