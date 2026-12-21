import { useTranslation } from 'react-i18next';
import { Button, StatusDot, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE, useSnapshot } from './useWordpress';

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:wordpress');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const open = useOpenWorkspace();
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="wp-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      {status === 'down' ? <p className="text-sm text-hud-danger">{t('widget.offline')}</p> : (
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-hud-primary" data-testid="wp-widget-posts">{s ? t('widget.posts', { count: s.counts.posts ?? 0 }) : '—'}</span>
          <span className="text-hud-muted">{t('widget.drafts', { count: s?.counts.drafts ?? 0 })}</span>
          <span className={s?.counts.pendingComments ? 'text-hud-warn' : 'text-hud-muted'}>{t('widget.pending', { count: s?.counts.pendingComments ?? 0 })}</span>
          {s && <span className="text-xs tabular-nums text-hud-muted">{t('widget.latency', { ms: s.latencyMs })}</span>}
        </div>)}
      <Button className="mt-auto" onClick={() => open(MODULE, { instanceId })}>{t('widget.open')}</Button>
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { snapshot: s, status } = useSnapshot(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="wp-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted"><span>{s ? `${s.counts.posts ?? 0} · ${s.counts.pendingComments ?? 0}` : '—'}</span><StatusDot status={status} label={false} /></span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:wordpress');
  const { data = [] } = useInstances(MODULE);
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  return (
    <div className="flex h-full flex-col p-3">
      <p className="mb-1 text-xs text-hud-muted">{t('widget.summary', { count: list.length, down: list.filter((i) => i.status === 'down').length })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : <ul className="hud-instance-list min-h-0 flex-1 overflow-auto">{list.map((i) => <Row key={i.id} id={i.id} name={i.name} />)}</ul>}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} /> : <Aggregate ids={instanceIds} />;
}
