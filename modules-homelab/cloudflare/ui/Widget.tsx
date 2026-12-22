import { useTranslation } from 'react-i18next';
import { Button, StatusDot, useInstances, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { fmtInt, MODULE, useSnapshot } from './useCloudflare';

function Single({ instanceId }: { instanceId: string }) {
  const { t, i18n } = useTranslation('mod:cloudflare');
  const { data = [] } = useInstances(MODULE);
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  const open = useOpenWorkspace();
  const bad = s?.ddns?.results.filter((r) => r.status === 'failed' || r.status === 'not_found').length ?? 0;
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="cf-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span>
        <StatusDot status={status} />
      </div>
      {status === 'down' ? <p className="text-sm text-hud-danger">{t('widget.offline')}</p> : (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-hud-primary" data-testid="cf-widget-zones">{s ? t('widget.zones', { count: s.counts.zones }) : '—'}</span>
          <span className="tabular-nums text-hud-muted">{t('widget.records', { count: s?.counts.records ?? 0, formatted: fmtInt(s?.counts.records, i18n.language) })}</span>
          {s?.counts.tunnels != null && <span className={s.counts.tunnelsDown ? 'text-hud-danger' : 'text-hud-ok'}>{t('widget.tunnels', { ok: s.counts.tunnels - (s.counts.tunnelsDown ?? 0), total: s.counts.tunnels })}</span>}
        </div>)}
      <ul className="min-h-0 flex-1 overflow-auto text-xs">
        {(s?.zones ?? []).slice(0, 4).map((z) => (
          <li key={z.id} className="flex justify-between border-t border-hud-border/50 py-1 first:border-0">
            <span className="truncate">{z.name}</span><span className={z.status === 'active' ? 'text-hud-ok' : 'text-hud-warn'}>{z.status}</span>
          </li>))}
      </ul>
      {s?.ddns && <p className={`text-xs ${bad ? 'text-hud-danger' : 'text-hud-muted'}`} data-testid="cf-widget-ddns">{t('widget.ddns', { ip: s.ddns.ip.ipv4 ?? s.ddns.ip.ipv6 ?? '—' })}{bad ? ` · ${t('widget.ddnsIssues', { count: bad })}` : ''}</p>}
      <Button onClick={() => open(MODULE, { instanceId })}>{t('widget.open')}</Button>
    </div>
  );
}

function Row({ id, name }: { id: string; name: string }) {
  const { snapshot: s, status } = useSnapshot(id);
  return (
    <li className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="cf-row">
      <span className="truncate text-sm">{name}</span>
      <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted"><span>{s ? `${s.counts.zones} · ${s.counts.records}` : '—'}</span><StatusDot status={status} label={false} /></span>
    </li>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:cloudflare');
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
