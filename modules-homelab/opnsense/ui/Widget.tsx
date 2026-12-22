import { useTranslation } from 'react-i18next';
import { Meter, Sparkline, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { fmtBps, fmtUptime, healthText, statusText, useSnapshot, type Snapshot } from './useOpnsense';

/** Ligne de synthèse reverse-proxy / SSL : rendue seulement si au moins un plugin est détecté. */
function ProxyLine({ s }: { s: Snapshot | null }) {
  const { t } = useTranslation('mod:opnsense');
  const p = s?.proxy; const c = s?.capabilities;
  if (!s || !c || !(c.haproxy || c.nginx || c.acme)) return null;
  const svc = (k: 'haproxy' | 'nginx') => c[k] && p?.[k] ? <span key={k} className={p[k]!.status === 'running' ? 'text-hud-ok' : 'text-hud-danger'}>{t(`proxy.${k}`)} {t(p[k]!.status === 'running' ? 'proxy.active' : 'proxy.error')}</span> : null;
  const a = c.acme ? p?.acme : undefined;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hud-border/50 pt-1 text-xs" data-testid="opnsense-proxy-line">
      <span className="flex gap-2">{svc('haproxy')}{svc('nginx')}</span>
      {a && (a.failed > 0 ? <span className="text-hud-danger">{t('proxy.acmeFailed', { count: a.failed })}</span>
        : a.expiringSoon > 0 && a.minDaysLeft !== null ? <span className="text-hud-warn">{t('proxy.acmeExpiring', { count: Math.max(a.minDaysLeft, 0) })}</span>
        : <span className="text-hud-primary">{t('proxy.acmeOk', { count: a.ok })}</span>)}
    </div>);
}

/** État des mises à jour, tel que vu par la dernière collecte. */
function UpdateLine({ s }: { s: Snapshot | null }) {
  const { t } = useTranslation('mod:opnsense');
  const f = s?.system?.firmware;
  if (!f) return null;
  const [cls, text] = f.updates > 0 ? ['text-hud-warn', t('widget.updates', { count: f.updates })]
    : f.state === 'major_only' ? ['text-hud-warn', t('widget.major')]
    : f.state === 'up_to_date' ? ['text-hud-ok', t('firmware.upToDate')]
    : f.state === 'error' ? ['text-hud-danger', t('firmware.state.error')]
    : f.state === 'unknown' ? ['text-hud-muted', t('firmware.state.unknown')] : [null, null];
  return text ? <p className={`text-xs ${cls}`} data-testid="opnsense-updates-line">{text}</p> : null;
}

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:opnsense');
  const { data = [] } = useInstances('opnsense');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, samples, status } = useSnapshot(instanceId);
  const gw = s?.gateways.find((g) => g.name.toLowerCase().includes('wan')) ?? s?.gateways[0];
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="opnsense-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      <p className="text-xs text-hud-muted">{t('stats.version')} {s?.system.version ?? '—'} · {t('stats.uptime')} {fmtUptime(s?.system.uptimeSec, t)}</p>
      <UpdateLine s={s} />
      <div className="grid grid-cols-2 gap-2">
        <Meter value={s?.system.cpuPct ?? null} label={t('stats.cpu')} />
        <Meter value={s?.system.mem?.pct ?? null} label={t('stats.mem')} />
      </div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-hud-muted">{t('stats.wan')}</span>
        {gw ? <span className={healthText[gw.health]}>{t(`gateway.health.${gw.health}`)} · {gw.rttMs === null ? '—' : `${gw.rttMs} ${t('unit.ms')}`}</span> : <span className="text-hud-muted">{t('widget.noWan')}</span>}
      </div>
      <p className={`text-sm tabular-nums ${statusText[status]}`} data-testid="opnsense-wan">↓ {fmtBps(s?.wan?.rxBps, t)} · ↑ {fmtBps(s?.wan?.txBps, t)}</p>
      <Sparkline values={samples.map((x) => x.rxBps)} min={0} label={t('chart.wanRx')} className={statusText[status]} />
      <ProxyLine s={s} />
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('mod:opnsense');
  const { snapshot: s, status } = useSnapshot(id);
  const bad = s?.gateways.filter((g) => g.health !== 'ok' && g.health !== 'pending').length ?? 0;
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="opnsense-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted">
        <span>{t('stats.cpu')} {s?.system.cpuPct ?? '—'} %</span>
        <span>↓ {fmtBps(s?.wan?.rxBps, t)}</span>
        {bad > 0 && <span className="text-hud-warn">{t('widget.gateways')} {bad}</span>}
        {s?.proxy?.acme && s.capabilities?.acme && s.proxy.acme.expiringSoon > 0 && <span className="text-hud-warn">{t('proxy.acmeExpiring', { count: Math.max(s.proxy.acme.minDaysLeft ?? 0, 0) })}</span>}
        {(s?.system?.firmware?.updates ?? 0) > 0 && <span className="text-hud-warn">{t('widget.updates', { count: s!.system.firmware!.updates })}</span>}
        <StatusDot status={status} label={false} />
      </span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:opnsense');
  const { data = [] } = useInstances('opnsense');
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
