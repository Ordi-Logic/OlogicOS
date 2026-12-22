import { useTranslation } from 'react-i18next';
import { Sparkline, StatusDot, useInstances, type WidgetProps } from '@ologicos/sdk';
import { usePolled, fmtBytes, type SiteStatus, type Stats } from './api';
import { base } from './api';

const tone = { ok: 'text-hud-ok', degraded: 'text-hud-warn', down: 'text-hud-danger', unknown: 'text-hud-muted' } as const;

function Single({ instanceId }: { instanceId: string }) {
  const { t } = useTranslation('mod:web-server');
  const { data: st } = usePolled<SiteStatus>(`${base}/instances/${instanceId}/status`, 15_000);
  const { data: stats } = usePolled<Stats>(`${base}/instances/${instanceId}/stats?range=1h`, 30_000);
  const tot = stats?.totals;
  const last = stats?.series.at(-1);
  const errPct = tot && tot.req ? Math.round(((tot.classes['4'] ?? 0) + (tot.classes['5'] ?? 0)) / tot.req * 100) : 0;
  const state = st?.state ?? 'unknown';
  return (
    <div className="flex h-full flex-col gap-2 p-3" data-testid="web-widget">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{st?.name ?? '—'}</span>
        <StatusDot status={state} />
      </div>
      <p className="truncate text-xs text-hud-muted">{st?.hosts.join(', ') || t('site.defaultSite')} · {[st?.http && `HTTP ${st.http.port}`, st?.https && `HTTPS ${st.https.port}`].filter(Boolean).join(' · ')}</p>
      <p className={`text-2xl tabular-nums ${tone[state]}`}>{last ? last.req : 0}<span className="ml-1 text-sm text-hud-muted">{t('widget.reqPerMin')}</span></p>
      <Sparkline values={(stats?.series ?? []).map((s) => s.req)} min={0} label={t('chart.requests')} className={tone[state]} />
      <p className="text-xs text-hud-muted">{t('widget.summary', { req: tot?.req ?? 0, bytes: fmtBytes(tot?.bytes ?? 0), err: errPct })}</p>
      {st?.tlsDays !== null && st?.tlsDays !== undefined && <p className={`text-xs ${st.tlsDays <= 14 ? 'text-hud-warn' : 'text-hud-muted'}`}>{t('widget.cert', { days: st.tlsDays })}</p>}
    </div>
  );
}

function Aggregate({ ids }: { ids?: string[] }) {
  const { t } = useTranslation('mod:web-server');
  const { data = [] } = useInstances('web-server');
  const list = data.filter((i) => i.enabled && (!ids || ids.includes(i.id)));
  const down = list.filter((i) => i.status === 'down').length;
  return (
    <div className="flex h-full flex-col p-3">
      <p className="mb-1 text-xs text-hud-muted">{t('widget.sites', { count: list.length, down })}</p>
      {list.length === 0 ? <p className="text-sm text-hud-muted">{t('empty')}</p> : (
        <ul className="hud-instance-list min-h-0 flex-1 overflow-auto">
          {list.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-2 border-t border-hud-border/50 py-1.5 first:border-0">
              <span className="truncate text-sm">{i.name}</span><StatusDot status={i.status} label={false} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Widget({ instanceId, instanceIds, mode }: WidgetProps) {
  return mode === 'single' && instanceId ? <Single instanceId={instanceId} /> : <Aggregate ids={instanceIds} />;
}
