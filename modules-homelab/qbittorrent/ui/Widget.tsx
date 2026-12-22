import { useTranslation } from 'react-i18next';
import { Button, StatusDot, useAuthRole, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { base, connClass, errText, fmtBytes, fmtEta, fmtPct, fmtSpeed, MODULE, post, statusText, useAction, useSnapshot, type Snapshot } from './useQbit';

function Single({ instanceId, compact }: { instanceId: string; compact: boolean }) {
  const { t, i18n } = useTranslation('mod:qbittorrent');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot, setSnapshot, status } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const open = useOpenWorkspace();
  const { run, busy, error } = useAction();
  const s = snapshot?.server;
  const down = status === 'down';

  const toggleTurtle = async () => {
    const r = await run(() => post<{ snapshot: Snapshot }>(`${base(instanceId)}/transfer/toggle-alt-speed`, { enabled: !s?.altSpeed }));
    if (r?.snapshot) setSnapshot(r.snapshot);
  };

  return (
    <div className={`flex h-full flex-col ${compact ? 'gap-1 p-2' : 'gap-2 p-3'}`} data-testid="qbit-widget">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="truncate text-left text-sm font-medium hover:text-hud-primary" onClick={() => open(MODULE, { instanceId })} title={t('widget.open')}>{inst?.name ?? '—'}</button>
        <StatusDot status={status} label={!compact} />
      </div>
      {down || !s ? (
        <p className={`text-sm ${statusText[status]}`} data-testid="qbit-widget-summary">{down ? t('widget.offline') : '—'}</p>
      ) : (
        <>
          <p className={`text-xs ${connClass[s.connectionStatus]}`} data-testid="qbit-widget-network">{t(`network.${s.connectionStatus}`)}</p>
          <div className="flex items-center justify-between gap-2 text-sm tabular-nums" data-testid="qbit-widget-speeds">
            <span aria-label={t('widget.download')}>↓ {fmtSpeed(s.dlSpeed, i18n.language)}</span>
            <span aria-label={t('widget.upload')}>↑ {fmtSpeed(s.upSpeed, i18n.language)}</span>
            <Button
              variant={s.altSpeed ? 'primary' : 'ghost'} className="!px-2 !py-0.5 text-xs" aria-pressed={s.altSpeed} disabled={!canAct || busy}
              title={t('widget.turtleHint')} onClick={() => void toggleTurtle()} data-testid="qbit-turtle"
            >
              {t(s.altSpeed ? 'widget.turtleOn' : 'widget.turtleOff')}
            </Button>
          </div>
          <p className="text-xs text-hud-muted" data-testid="qbit-widget-disk">{t('widget.free')} {fmtBytes(s.freeSpace, i18n.language)}</p>
          <p className="flex gap-3 text-xs" data-testid="qbit-widget-counts">
            <span>{t('widget.running', { count: snapshot?.counts.downloading ?? 0 })}</span>
            <span>{t('widget.seeding', { count: snapshot?.counts.seeding ?? 0 })}</span>
            <span className={snapshot?.counts.errored ? 'text-hud-danger' : ''}>{t('widget.errors', { count: snapshot?.counts.errored ?? 0 })}</span>
          </p>
          <ul className="min-h-0 flex-1 overflow-auto">
            {(snapshot?.top ?? []).slice(0, compact ? 2 : 3).map((x) => (
              <li key={x.hash} className="py-1" data-testid="qbit-widget-top">
                <div className="flex justify-between gap-2 text-xs"><span className="truncate">{x.name}</span><span className="shrink-0 text-hud-muted">{fmtPct(x.progress, i18n.language)} · {fmtEta(x.eta)}</span></div>
                <div role="progressbar" aria-label={x.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(x.progress * 100)} className="mt-1 h-1 overflow-hidden rounded-full bg-hud-border/60">
                  <div className="h-full rounded-full bg-hud-accent" style={{ width: `${Math.round(x.progress * 100)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert" className="text-xs text-hud-danger">{errText(t, error)}</p>}
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t, i18n } = useTranslation('mod:qbittorrent');
  const { snapshot: s, status } = useSnapshot(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="qbit-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{s ? `↓ ${fmtSpeed(s.server.dlSpeed, i18n.language)} ↑ ${fmtSpeed(s.server.upSpeed, i18n.language)}` : '—'}</span>
        <span className="sr-only">{t('widget.running', { count: s?.counts.downloading ?? 0 })}</span>
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:qbittorrent');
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

export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} compact={compact} /> : <Aggregate ids={instanceIds} />;
}
