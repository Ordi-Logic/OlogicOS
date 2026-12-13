import { useTranslation } from 'react-i18next';
import { HudPanel, Meter } from '@ologicos/sdk';
import { fmtInt, type Ranked, type Snapshot } from '../useAdguard';
import TrafficChart from '../components/TrafficChart';

function Kpi({ label, value, testid }: { label: string; value: string; testid: string }) {
  return (
    <div className="rounded-md border border-hud-border p-3">
      <p className="hud-label">{label}</p>
      <p className="mt-1 text-2xl tabular-nums text-hud-primary" data-testid={testid}>{value}</p>
    </div>
  );
}

function Top({ title, rows, testid, extra }: { title: string; rows: (Ranked & { avgMs?: number | null })[]; testid: string; extra?: (r: Ranked & { avgMs?: number | null }) => string }) {
  const { t, i18n } = useTranslation('mod:adguard-home');
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <HudPanel title={title}>
      {rows.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
        <ol className="flex flex-col gap-1.5 text-sm" data-testid={testid}>
          {rows.map((r) => (
            <li key={r.name} className="flex flex-col gap-0.5">
              <span className="flex justify-between gap-2"><span className="truncate">{r.name}</span><span className="tabular-nums text-hud-muted">{fmtInt(r.count, i18n.language)}{extra ? ` · ${extra(r)}` : ''}</span></span>
              <span className="h-1 overflow-hidden rounded-full bg-hud-border/60"><span className="block h-full rounded-full bg-hud-accent" style={{ width: `${(r.count / max) * 100}%` }} /></span>
            </li>))}
        </ol>)}
    </HudPanel>
  );
}

export default function Dashboard({ snapshot }: { snapshot: Snapshot }) {
  const { t, i18n } = useTranslation('mod:adguard-home');
  const k = snapshot.kpi;
  const lang = i18n.language;
  return (
    <div className="flex flex-col gap-4" data-testid="adguard-dashboard">
      {snapshot.alerts.length > 0 && (
        <HudPanel title={t('alerts.title')}>
          <ul className="flex flex-col gap-1 text-sm" data-testid="adguard-alerts">
            {snapshot.alerts.map((a, i) => <li key={`${a.kind}-${a.id ?? ''}-${i}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>{t(`alerts.${a.kind}`, { id: a.id ?? '', defaultValue: a.kind })}</li>)}
          </ul>
        </HudPanel>)}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label={t('kpi.queries')} value={fmtInt(k?.queries, lang)} testid="adguard-kpi-queries" />
        <Kpi label={t('kpi.blocked')} value={k ? `${fmtInt(k.blocked, lang)} (${k.blockedPct} %)` : '—'} testid="adguard-kpi-blocked" />
        <Kpi label={t('kpi.latency')} value={k?.avgMs === null || k?.avgMs === undefined ? '—' : `${k.avgMs} ms`} testid="adguard-kpi-latency" />
        <Kpi label={t('kpi.threats')} value={k ? `${fmtInt(k.malware, lang)} / ${fmtInt(k.parental, lang)}` : '—'} testid="adguard-kpi-threats" />
      </div>
      <Meter value={k?.blockedPct ?? null} warn={101} label={t('kpi.blockedPct')} display={k ? `${k.blockedPct} %` : '—'} />
      <HudPanel title={t('chart.title')}><TrafficChart queries={snapshot.series.queries} blocked={snapshot.series.blocked} /></HudPanel>
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
        <Top title={t('top.domains')} rows={snapshot.top.domains} testid="adguard-top-domains" />
        <Top title={t('top.blocked')} rows={snapshot.top.blocked} testid="adguard-top-blocked" />
        <Top title={t('top.clients')} rows={snapshot.top.clients} testid="adguard-top-clients" />
        <Top title={t('top.upstreams')} rows={snapshot.top.upstreams} testid="adguard-top-upstreams" extra={(r) => (r.avgMs === null || r.avgMs === undefined ? '—' : `${r.avgMs} ms`)} />
      </div>
      {snapshot.filters && <p className="text-xs text-hud-muted">{t('filters.summary', { rules: fmtInt(snapshot.filters.rulesTotal, lang), lists: snapshot.filters.lists.filter((l) => l.enabled).length })}</p>}
    </div>
  );
}
