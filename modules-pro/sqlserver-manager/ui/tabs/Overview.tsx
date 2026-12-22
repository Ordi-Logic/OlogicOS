import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import { fmtAge, fmtMb, fmtNum, fmtRate, fmtUptime, type Sample, type Snapshot } from '../useSqlServer';

export default function Overview({ snapshot: s, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:sqlserver-manager');
  const pleLow = s.alerts.some((a) => a.kind === 'ple-low');
  const mem = s.memory;
  return (
    <div className="flex flex-col gap-3" data-testid="mssql-overview">
      {s.alerts.length > 0 && (
        <ul role="alert" className="flex flex-col gap-1 text-sm" data-testid="mssql-alerts">
          {s.alerts.map((a) => (
            <li key={`${a.kind}|${a.id}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>
              {t(`alerts.${a.kind}`, { id: a.id, db: a.db as string, state: a.state as string, ple: a.ple as number, spid: a.headSpid as number, blocked: a.blocked as number, age: fmtAge(a.ageHours as number | null, t), defaultValue: a.kind })}
            </li>))}
        </ul>)}
      <div className="grid gap-3 md:grid-cols-2">
        <HudPanel>
          <div className="flex flex-col gap-3">
            <Meter value={s.cpu?.sqlPct ?? null} warn={85} label={t('stats.cpuSql')} />
            <Meter value={s.cpu?.otherPct ?? null} warn={85} label={t('stats.cpuOther')} />
            <Meter value={mem?.pct ?? null} warn={95} label={t('stats.memory')} display={mem ? `${fmtMb(mem.committedMb, t)} / ${fmtMb(mem.targetMb, t)}` : '—'} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <div><dt className="text-hud-muted">{t('stats.version')}</dt><dd className="truncate" title={s.version ?? ''}>{s.productVersion ?? '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.uptime')}</dt><dd>{fmtUptime(s.uptimeSec, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.bufferPool')}</dt><dd>{fmtMb(mem?.bufferPoolMb, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.connections')}</dt><dd>{fmtNum(s.connections)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.sessions')}</dt><dd>{s.sessions ? `${s.sessions.active} / ${s.sessions.total}` : '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.blocked')}</dt><dd className={s.blocking?.count ? 'text-hud-danger' : ''}>{fmtNum(s.blocking?.count)}</dd></div>
            </dl>
          </div>
        </HudPanel>
        <HudPanel>
          <div className="flex flex-col gap-3">
            <div className={pleLow ? 'text-hud-warn' : 'text-hud-primary'} data-testid="mssql-ple-chart">
              <div className="flex justify-between text-xs"><span>{t('stats.ple')}</span><span className="tabular-nums text-hud-text">{fmtNum(s.ple)} {t('unit.sec')}</span></div>
              <Sparkline values={samples.map((x) => x.ple)} min={0} label={t('stats.ple')} height={32} />
            </div>
            <div className="text-hud-primary">
              <div className="flex justify-between text-xs"><span>{t('stats.batch')}</span><span className="tabular-nums text-hud-text">{fmtRate(s.batchPerSec)} /{t('unit.sec')}</span></div>
              <Sparkline values={samples.map((x) => x.batchPerSec)} min={0} label={t('stats.batch')} height={32} />
            </div>
            <div className="text-hud-ok">
              <div className="flex justify-between text-xs"><span>{t('stats.cpuSql')}</span><span className="tabular-nums text-hud-text">{s.cpu ? `${s.cpu.sqlPct} %` : '—'}</span></div>
              <Sparkline values={samples.map((x) => x.cpuSql)} min={0} max={100} label={t('stats.cpuSql')} height={32} />
            </div>
            <div className="text-hud-warn">
              <div className="flex justify-between text-xs"><span>{t('stats.blocked')}</span><span className="tabular-nums text-hud-text">{fmtNum(s.blocking?.count)}</span></div>
              <Sparkline values={samples.map((x) => x.blocked)} min={0} label={t('stats.blocked')} height={32} />
            </div>
          </div>
        </HudPanel>
      </div>
    </div>
  );
}
