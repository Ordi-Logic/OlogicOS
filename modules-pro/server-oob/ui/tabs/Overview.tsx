import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import { fmtC, fmtRpm, fmtW, type Sample, type Snapshot } from '../useServerOob';

const pctOf = (v: number | null, max: number) => (v === null || max <= 0 ? null : Math.min(100, (v / max) * 100));

export default function Overview({ snapshot: s, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:server-oob');
  const thr = s.fanControl.thresholdC;
  const warnPct = ((thr - 5) / thr) * 100;
  const cap = s.power.psus.reduce((a, p) => a + (p.capacityW ?? 0), 0) || Math.max(1, ...samples.map((x) => x.watts ?? 0));
  const fanPcts = s.fans.map((f) => f.pct).filter((n): n is number => n !== null);
  const avgPct = fanPcts.length ? fanPcts.reduce((a, b) => a + b, 0) / fanPcts.length : null;
  return (
    <div className="flex flex-col gap-4" data-testid="oob-overview">
      {s.alerts.length > 0 && (
        <HudPanel title={t('alerts.title')}>
          <ul className="flex flex-col gap-1 p-3 text-sm" data-testid="oob-alerts">
            {s.alerts.map((a, i) => (
              <li key={`${a.kind}-${a.id ?? ''}-${i}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>{t(`alerts.${a.kind}`, { id: a.id ?? '', celsius: a.celsius ?? '', defaultValue: a.kind })}</li>))}
          </ul>
        </HudPanel>)}
      <div className="grid gap-4 md:grid-cols-2">
        <HudPanel title={t('overview.gauges')}>
          <div className="flex flex-col gap-3 p-3">
            <Meter value={pctOf(s.totals.watts, cap)} warn={90} label={t('stats.power')} display={fmtW(s.totals.watts, t)} />
            <Meter value={pctOf(s.totals.inletC, thr)} warn={warnPct} label={t('stats.inlet')} display={fmtC(s.totals.inletC, t)} />
            <Meter value={pctOf(s.totals.maxCpuC, thr)} warn={warnPct} label={t('stats.cpu')} display={fmtC(s.totals.maxCpuC, t)} />
            <Meter value={avgPct} warn={101} label={t('stats.fans')} display={fmtRpm(s.totals.avgRpm, t)} />
          </div>
        </HudPanel>
        <HudPanel title={t('overview.history')}>
          <div className="flex flex-col gap-3 p-3">
            <div>
              <p className="hud-label mb-1">{t('overview.thermalChart')}</p>
              <Sparkline values={samples.map((x) => x.inlet)} label={t('stats.inlet')} className="text-hud-primary" />
              <Sparkline values={samples.map((x) => x.maxCpu)} label={t('stats.cpu')} className="text-hud-warn" />
            </div>
            <div>
              <p className="hud-label mb-1">{t('overview.powerChart')}</p>
              <Sparkline values={samples.map((x) => x.watts)} min={0} label={t('stats.power')} className="text-hud-accent" />
            </div>
            <p className="text-xs text-hud-muted">{t('overview.points', { count: samples.length })}</p>
          </div>
        </HudPanel>
      </div>
    </div>
  );
}
