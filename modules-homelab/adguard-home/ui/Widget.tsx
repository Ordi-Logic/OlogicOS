import { useTranslation } from 'react-i18next';
import { Button, Meter, StatusDot, useAuthRole, useInstances, type WidgetProps } from '@ologicos/sdk';
import { base, errText, fmtClock, fmtInt, post, statusText, useAction, useCountdown, useSnapshot, type Snapshot } from './useAdguard';

function Single({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:adguard-home');
  const { data = [] } = useInstances('adguard-home');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot, setSnapshot, status } = useSnapshot(instanceId);
  const canAct = useAuthRole(['admin', 'operator']);
  const { run, busy, error } = useAction();
  const p = snapshot?.protection ?? null;
  const left = useCountdown(p?.enabled === false ? p.pausedUntil : null);
  const k = snapshot?.kpi ?? null;
  const toggle = async () => {
    const body = p?.enabled ? { enabled: false, durationSec: 300 } : { enabled: true };
    const r = await run(() => post<{ snapshot: Snapshot }>(`${base(instanceId)}/protection`, body));
    if (r?.snapshot) setSnapshot(r.snapshot);
  };
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="adguard-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      <p className={`text-sm ${p ? (p.enabled ? 'text-hud-ok' : 'text-hud-warn') : 'text-hud-muted'}`} data-testid="adguard-widget-protection">
        {!p ? '—' : p.enabled ? t('protection.on') : left !== null ? t('protection.pausedFor', { time: fmtClock(left) }) : t('protection.off')}
      </p>
      <p className={`text-2xl tabular-nums ${statusText[status]}`} data-testid="adguard-widget-queries">
        {fmtInt(k?.queries, i18n.language)}<span className="ml-1 text-sm text-hud-muted">{t('widget.queries')}</span>
      </p>
      <Meter value={k?.blockedPct ?? null} warn={101} label={t('kpi.blockedPct')} display={k ? `${k.blockedPct} %` : '—'} />
      <p className="text-xs text-hud-muted" data-testid="adguard-widget-latency">{t('kpi.latency')} {k?.avgMs === null || k?.avgMs === undefined ? '—' : `${k.avgMs} ms`}</p>
      {canAct && p && <Button className="mt-auto" disabled={busy} onClick={() => void toggle()}>{p.enabled ? t('widget.pause5') : t('protection.enable')}</Button>}
      {error && <p role="alert" className="text-xs text-hud-danger">{errText(t, error)}</p>}
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:adguard-home');
  const { snapshot: s, status } = useSnapshot(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="adguard-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{s?.kpi ? `${s.kpi.blockedPct} %` : '—'}</span>
        {s?.protection && !s.protection.enabled ? <span className="text-hud-warn">{t('protection.off')}</span> : null}
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:adguard-home');
  const { data = [] } = useInstances('adguard-home');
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
