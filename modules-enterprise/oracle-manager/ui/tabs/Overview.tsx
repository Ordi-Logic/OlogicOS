import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import { fmtNum, fmtRate, fmtUptime, type Sample, type Snapshot } from '../useOracle';

const Stat = ({ label, value, id }: { label: string; value: string; id?: string }) => (
  <div className="flex flex-col"><span className="hud-label">{label}</span><span className="text-lg tabular-nums" data-testid={id}>{value}</span></div>
);

export default function Overview({ snapshot: s, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:oracle-manager');
  const m = s.metrics;
  return (
    <div className="flex flex-col gap-3" data-testid="ora-overview">
      <HudPanel title={t('stats.instance')}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label={t('stats.version')} value={s.version ?? '—'} />
          <Stat label={t('stats.database')} value={s.dbName ?? '—'} />
          <Stat label={t('stats.role')} value={s.role ?? '—'} />
          <Stat label={t('stats.openMode')} value={s.openMode ?? '—'} />
          <Stat label={t('stats.logMode')} value={s.logMode ?? '—'} />
          <Stat label={t('stats.uptime')} value={fmtUptime(s.uptimeSec, t)} />
          <Stat label={t('stats.sessions')} value={s.sessions ? `${fmtNum(s.sessions.total)}${s.sessions.limit ? ` / ${fmtNum(s.sessions.limit)}` : ''}` : '—'} id="ora-stat-sessions" />
          <Stat label={t('stats.activeSessions')} value={fmtNum(s.sessions?.active)} />
        </div>
      </HudPanel>
      <HudPanel title={t('stats.performance')}>
        {m ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label={t('stats.cpu')} value={m.cpuPct === null ? '—' : `${fmtRate(m.cpuPct)} %`} />
            <Stat label={t('stats.tps')} value={fmtRate(m.tps)} id="ora-stat-tps" />
            <Stat label={t('stats.execPerSec')} value={fmtRate(m.execPerSec)} />
            <Stat label={t('stats.activeAvg')} value={fmtRate(m.activeSessionsAvg)} />
            <Stat label={t('stats.bufferHit')} value={m.bufferHitPct === null ? '—' : `${fmtRate(m.bufferHitPct)} %`} />
            <Stat label={t('stats.physReads')} value={fmtRate(m.physReadsPerSec)} />
            <Stat label={t('stats.logicalReads')} value={fmtRate(m.logicalReadsPerSec)} />
            <Stat label={t('stats.openCursors')} value={fmtNum(m.openCursors)} />
          </div>
        ) : <p className="text-sm text-hud-muted">{t('stats.unavailable')}</p>}
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <Sparkline values={samples.map((x) => x.tps)} min={0} label={t('stats.tps')} height={40} className="text-hud-primary" />
          <Sparkline values={samples.map((x) => x.cpuPct)} min={0} max={100} label={t('stats.cpu')} height={40} className="text-hud-accent" />
          <Sparkline values={samples.map((x) => x.sessions)} min={0} label={t('stats.sessions')} height={40} className="text-hud-ok" />
        </div>
        {s.sessions?.pct != null && <div className="mt-3"><Meter value={s.sessions.pct} warn={85} label={t('stats.sessionsLimit')} /></div>}
      </HudPanel>
      <HudPanel title={t('alerts.title')}>
        {s.alerts.length === 0 ? <p className="text-sm text-hud-ok" data-testid="ora-no-alerts">{t('alerts.none')}</p> : (
          <ul className="flex flex-col gap-1" data-testid="ora-alerts">
            {s.alerts.map((a) => <li key={`${a.kind}|${a.id}`} className={`text-sm ${a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}`}>{t(`alerts.${a.kind}`, { ...a, defaultValue: a.kind })}</li>)}
          </ul>)}
        {s.unavailable.length > 0 && <p className="mt-2 text-xs text-hud-muted">{t('alerts.unavailable', { sections: s.unavailable.map((u) => `${u.section} (${u.code})`).join(', ') })}</p>}
      </HudPanel>
    </div>
  );
}
