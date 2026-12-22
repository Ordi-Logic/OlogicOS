import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { consolidate, useAllSnapshots, useSnapshot } from './useCme';

/** Répartition 5 GHz / 2,4 GHz : deux segments proportionnels (tokens du thème) + valeurs en texte. */
function BandSplit({ c5, c24 }: { c5: number; c24: number }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const total = c5 + c24;
  return (
    <div data-testid="cme-split">
      <div className="mb-1 flex justify-between text-xs"><span className="hud-label">{t('widget.split')}</span><span><b className="text-hud-primary" data-testid="cme-c5">{c5}</b> / <b className="text-hud-text" data-testid="cme-c24">{c24}</b></span></div>
      <div role="img" aria-label={`${t('band.5')}: ${c5} · ${t('band.2.4')}: ${c24}`} className="flex h-1.5 overflow-hidden rounded-full bg-hud-border/60">
        {total > 0 && <><div className="h-full bg-hud-accent" style={{ width: `${(c5 / total) * 100}%` }} /><div className="h-full bg-hud-warn" style={{ width: `${(c24 / total) * 100}%` }} /></>}
      </div>
      <div className="mt-1 flex justify-between text-xs text-hud-muted"><span>{t('band.5')}</span><span>{t('band.2.4')}</span></div>
    </div>
  );
}

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const { data = [] } = useInstances('cisco-mobility-express');
  const inst = data.find((i) => i.id === instanceId);
  const { snapshot: s, status } = useSnapshot(instanceId);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="cme-widget">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{inst?.name ?? '—'}</span><StatusDot status={status} /></div>
      <p className="truncate text-xs text-hud-muted" data-testid="cme-widget-master">{s ? (s.controller.masterAp ? t('widget.master', { name: s.controller.masterAp }) : t('widget.noMaster')) : ''}{s?.controller.aireosVersion ? ` · ${t('widget.version', { version: s.controller.aireosVersion })}` : ''}</p>
      <p className="text-2xl tabular-nums text-hud-primary" data-testid="cme-widget-aps">{s ? t('widget.apsOnline', { up: s.controller.apsRegistered, total: s.controller.apsConfigured }) : '—'}</p>
      <p className="text-sm"><span className="tabular-nums text-hud-text" data-testid="cme-widget-clients">{s ? s.controller.clientsTotal : '—'}</span> <span className="text-xs text-hud-muted">{t('widget.clients')}</span></p>
      {s && <BandSplit c5={s.clientsByBand['5']} c24={s.clientsByBand['2.4']} />}
      {s?.alerts.length ? <p role="alert" className="text-xs text-hud-warn" data-testid="cme-widget-alert">{t('widget.alerts', { count: s.alerts.length })}: {s.alerts.map((a) => a.id).join(', ')}</p> : null}
    </div>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const { data = [] } = useInstances('cisco-mobility-express');
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  const rows = useAllSnapshots(list.map((i) => ({ id: i.id, name: i.name })));
  const sum = consolidate(rows);
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="cme-widget-all">
      <p className="text-xs text-hud-muted">{t('widget.summary', { online: sum.online, count: list.length })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <>
          <p className="text-2xl tabular-nums text-hud-primary" data-testid="cme-total-aps">{t('widget.apsOnline', { up: sum.apsUp, total: sum.apsTotal })}</p>
          <p className="text-sm"><span className="tabular-nums" data-testid="cme-total-clients">{sum.clients}</span> <span className="text-xs text-hud-muted">{t('widget.clients')}</span></p>
          <BandSplit c5={sum.c5} c24={sum.c24} />
          <ul className="hud-instance-list min-h-0 flex-1 overflow-auto">
            {list.map((i) => {
              const s = rows.find((r) => r.id === i.id)?.snapshot ?? null;
              return (
                <li key={i.id} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0" data-testid="cme-row">
                  <span className="truncate text-sm">{i.name}</span>
                  <span className="flex items-center gap-3 text-xs tabular-nums text-hud-muted"><span>{s ? t('widget.apsOnline', { up: s.controller.apsRegistered, total: s.controller.apsConfigured }) : '—'}</span><span>{s?.controller.clientsTotal ?? '—'}</span><StatusDot status={s?.status ?? i.status} label={false} /></span>
                </li>);
            })}
          </ul>
        </>)}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  if (mode === 'aggregate' || !instanceId) return <Aggregate ids={instanceIds} />;
  return <Single instanceId={instanceId} />;
}
