import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { consolidate, fmtC, fmtRpm, fmtW, healthText, powerText, statusText, useAllSnapshots, useSnapshot } from './useServerOob';

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:server-oob');
  const { data = [] } = useInstances('server-oob');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="oob-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      <p className="flex items-center gap-3 text-xs">
        <span className={powerText(s?.powerState)} data-testid="oob-power">{s?.powerState ? t(`power.${s.powerState}`, { defaultValue: s.powerState }) : '—'}</span>
        <span className={healthText(s?.health ?? null)}>{s?.health ? t(`health.${s.health}`) : '—'}</span>
        <span className="truncate text-hud-muted">{s?.identity.model ?? ''}</span>
      </p>
      <p className={`text-2xl tabular-nums ${statusText[status]}`} data-testid="oob-watts">{fmtW(s?.totals.watts, t)}</p>
      <div className="grid grid-cols-2 gap-2 text-xs text-hud-muted">
        <span>{t('stats.maxTemp')} <b className="text-hud-text">{fmtC(s?.totals.maxTempC, t)}</b></span>
        <span>{t('stats.avgFan')} <b className="text-hud-text">{fmtRpm(s?.totals.avgRpm, t)}</b></span>
      </div>
      {s?.alerts?.length ? <p role="alert" className="text-xs text-hud-warn" data-testid="oob-alert">{t('widget.alerts', { count: s.alerts.length })}</p> : null}
    </div>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:server-oob');
  const { data = [] } = useInstances('server-oob');
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  const rows = useAllSnapshots(list.map((i) => ({ id: i.id, name: i.name })));
  const sum = consolidate(rows);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="oob-widget-all">
      <p className="text-xs text-hud-muted">{t('widget.summary', { count: list.length })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <>
          <p className="text-2xl tabular-nums text-hud-primary" data-testid="oob-total-watts">{fmtW(sum.watts, t)}</p>
          <p className="grid grid-cols-3 gap-2 text-xs text-hud-muted">
            <span>{t('stats.avgTemp')} <b className="text-hud-text">{fmtC(sum.avgTempC, t)}</b></span>
            <span>{t('stats.maxTemp')} <b className="text-hud-text">{fmtC(sum.maxTempC, t)}</b></span>
            <span>{t('stats.avgFan')} <b className="text-hud-text">{fmtRpm(sum.avgRpm, t)}</b></span>
          </p>
          <ul className="hud-instance-list min-h-0 flex-1 overflow-auto">
            {list.map((i) => {
              const s = rows.find((r) => r.id === i.id)?.snapshot ?? null;
              return (
                <li key={i.id} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="oob-row">
                  <span className="truncate text-sm">{i.name}</span>
                  <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
                    <span className={powerText(s?.powerState)}>{s?.powerState ? t(`power.${s.powerState}`, { defaultValue: s.powerState }) : '—'}</span>
                    <span className={healthText(s?.health ?? null)}>{s?.health ? t(`health.${s.health}`) : '—'}</span>
                    <span>{fmtW(s?.totals.watts, t)}</span>
                    <StatusDot status={s?.status ?? i.status} label={false} />
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} /> : <Aggregate ids={instanceIds} />;
}
