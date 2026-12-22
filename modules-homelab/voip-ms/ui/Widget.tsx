import { useTranslation } from 'react-i18next';
import { Button, StatusDot, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { fmtDate, fmtMoney, fmtPhone, isLow, MODULE, statusText, useSnapshot } from './useVoipms';

function Single({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:voip-ms');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const open = useOpenWorkspace();
  const low = isLow(s, Number(inst?.config?.lowBalanceThreshold) || 10);
  const missing = s ? s.counts.sipTotal - s.counts.sipRegistered : 0;
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="voipms-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      {status === 'down' ? <p className="text-sm text-hud-danger">{t('widget.offline')}</p> : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`rounded border px-1.5 py-0.5 tabular-nums ${low ? 'border-hud-warn text-hud-warn' : 'border-hud-accent text-hud-ok'}`} data-testid="voipms-balance">
            {t('widget.balance')} {fmtMoney(s?.balance?.current, i18n.language)}
          </span>
          <span className={missing > 0 ? 'text-hud-danger' : 'text-hud-primary'} data-testid="voipms-sip">
            {s ? t('widget.sip', { ok: s.counts.sipRegistered, total: s.counts.sipTotal }) : '—'}
          </span>
        </div>
      )}
      <ul className="min-h-0 flex-1 overflow-auto text-xs">
        {(s?.recentSms ?? []).slice(0, 2).map((m) => (
          <li key={m.id} className="border-t border-hud-border/50 py-1 first:border-0" data-testid="voipms-widget-sms">
            <span className="text-hud-primary">{m.direction === 'in' ? '←' : '→'} {fmtPhone(m.contact)}</span>
            <span className="ml-2 text-hud-muted">{fmtDate(m.date, i18n.language)}</span>
            <p className="truncate text-hud-text">{m.message}</p>
          </li>
        ))}
        {(s?.recentCalls ?? []).slice(0, 2).map((c) => (
          <li key={c.uniqueid} className="border-t border-hud-border/50 py-1" data-testid="voipms-widget-call">
            <span className={c.direction === 'in' && !c.answered ? 'text-hud-danger' : 'text-hud-primary'}>
              {t(c.direction === 'in' ? (c.answered ? 'calls.in' : 'calls.missed') : 'calls.out')} · {fmtPhone(c.direction === 'in' ? c.callerid.replace(/\D/g, '').slice(-10) : c.destination)}
            </span>
            <span className="ml-2 text-hud-muted">{fmtDate(c.date, i18n.language)}</span>
          </li>
        ))}
      </ul>
      <Button className={statusText[status]} onClick={() => open(MODULE, { instanceId, prompt: 'new-sms' })}>{t('widget.newSms')}</Button>
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { i18n } = useTranslation('mod:voip-ms');
  const { snapshot: s, status } = useSnapshot(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="voipms-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{fmtMoney(s?.balance?.current, i18n.language)}</span>
        <span>{s ? `${s.counts.sipRegistered}/${s.counts.sipTotal}` : '—'}</span>
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:voip-ms');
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
