import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import { cacheClass, connClass, fmtBytes, fmtNum, fmtPct, fmtRate, fmtMs, type Sample, type Snapshot } from '../usePostgres';

function Kpi({ label, value, tone = '', testId }: { label: string; value: string; tone?: string; testId?: string }) {
  return (
    <div className="rounded-md border border-hud-border bg-hud-surface px-3 py-2">
      <p className="hud-label">{label}</p>
      <p className={`text-xl tabular-nums ${tone}`} data-testid={testId}>{value}</p>
    </div>
  );
}

export default function Overview({ snapshot: s, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:postgres-manager');
  const c = s.connections;
  const rep = s.replication;
  return (
    <div className="flex flex-col gap-3" data-testid="pg-overview">
      {s.alerts.length > 0 && (
        <ul role="alert" className="flex flex-col gap-1 text-sm" data-testid="pg-alerts">
          {s.alerts.map((a) => (
            <li key={`${a.kind}|${a.id}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>
              {t(`alerts.${a.kind}`, { id: a.id, db: a.db as string, pct: (a.usedPct ?? a.hitPct) as number, max: a.max as number, total: a.total as number, pid: a.blockingPid as number, blocked: a.blocked as number, defaultValue: a.kind })}
            </li>))}
        </ul>)}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label={t('stats.connections')} value={c ? `${c.total} / ${c.max ?? '—'}` : '—'} tone={connClass(c?.usedPct)} testId="pg-kpi-connections" />
        <Kpi label={t('stats.cacheHit')} value={fmtPct(s.totals.cacheHitPct)} tone={cacheClass(s.totals.cacheHitPct)} testId="pg-kpi-cache" />
        <Kpi label={t('stats.txPerSec')} value={fmtRate(s.totals.txPerSec)} testId="pg-kpi-tx" />
        <Kpi label={t('stats.totalSize')} value={fmtBytes(s.totals.sizeBytes, t)} testId="pg-kpi-size" />
        <Kpi label={t('stats.active')} value={fmtNum(c?.active)} />
        <Kpi label={t('stats.idleInTx')} value={fmtNum(c?.idleInTx)} tone={c?.idleInTxLong ? 'text-hud-warn' : ''} />
        <Kpi label={t('stats.waiting')} value={fmtNum(c?.waiting)} tone={c?.waiting ? 'text-hud-warn' : ''} />
        <Kpi label={t('stats.blocked')} value={fmtNum(s.blocking?.count)} tone={s.blocking?.count ? 'text-hud-danger' : ''} testId="pg-kpi-blocked" />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <HudPanel title={t('overview.charts')}>
          <div className="flex flex-col gap-3 p-3">
            <div className="text-hud-primary">
              <div className="flex justify-between text-xs"><span>{t('stats.connections')}</span><span className="tabular-nums text-hud-text">{c ? `${c.usedPct ?? '—'} %` : '—'}</span></div>
              <Sparkline values={samples.map((x) => x.connections)} min={0} label={t('stats.connections')} height={36} />
            </div>
            <div className="text-hud-ok">
              <div className="flex justify-between text-xs"><span>{t('stats.txPerSec')}</span><span className="tabular-nums text-hud-text">{fmtRate(s.totals.txPerSec)} /{t('unit.sec')}</span></div>
              <Sparkline values={samples.map((x) => x.txPerSec)} min={0} label={t('stats.txPerSec')} height={36} />
            </div>
            <div className="text-hud-warn">
              <div className="flex justify-between text-xs"><span>{t('stats.blocked')}</span><span className="tabular-nums text-hud-text">{fmtNum(s.blocking?.count)}</span></div>
              <Sparkline values={samples.map((x) => x.blocked)} min={0} label={t('stats.blocked')} height={24} />
            </div>
          </div>
        </HudPanel>
        <HudPanel title={t('overview.server')}>
          <div className="flex flex-col gap-3 p-3">
            <Meter value={c?.usedPct ?? null} warn={80} label={t('stats.connectionsUsed')} display={c ? `${c.total} / ${c.max ?? '—'}` : '—'} />
            <Meter value={s.totals.cacheHitPct} warn={101} label={t('stats.cacheHit')} display={fmtPct(s.totals.cacheHitPct)} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <div><dt className="text-hud-muted">{t('stats.version')}</dt><dd>{s.version ?? '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.role')}</dt><dd>{s.role ? t(`role.${s.role}`) : '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.longRunning')}</dt><dd className={c?.longRunning ? 'text-hud-warn' : ''}>{fmtNum(c?.longRunning)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.idleInTxLong')}</dt><dd className={c?.idleInTxLong ? 'text-hud-warn' : ''}>{fmtNum(c?.idleInTxLong)}</dd></div>
              {rep?.role === 'primary' && <div className="col-span-2"><dt className="text-hud-muted">{t('stats.replicas')}</dt>
                <dd data-testid="pg-replicas">{rep.replicas.length === 0 ? t('overview.noReplicas') : rep.replicas.map((r) => `${r.name} · ${r.state ?? '—'} · ${fmtBytes(r.lagBytes, t)} · ${fmtMs(r.replayLagMs, t)}`).join(' | ')}</dd></div>}
              {rep?.role === 'standby' && <div className="col-span-2"><dt className="text-hud-muted">{t('stats.standby')}</dt>
                <dd data-testid="pg-standby">{`${rep.receiverStatus ?? '—'} · ${fmtBytes(rep.lagBytes ?? null, t)} · ${fmtMs(rep.replayDelayMs ?? null, t)}`}</dd></div>}
            </dl>
          </div>
        </HudPanel>
      </div>
      <HudPanel title={t('overview.databases')}>
        <div className="overflow-auto">
          <table className="w-full text-sm" data-testid="pg-databases">
            <thead><tr className="text-left text-hud-muted">
              <th className="px-3 py-1.5">{t('overview.name')}</th><th>{t('overview.size')}</th><th>{t('overview.connections')}</th><th>{t('overview.cacheHit')}</th>
              <th>{t('overview.commits')}</th><th>{t('overview.rollbacks')}</th><th>{t('overview.deadlocks')}</th><th>{t('overview.temp')}</th><th>{t('overview.extensions')}</th>
            </tr></thead>
            <tbody>
              {s.databases.map((d) => (
                <tr key={d.name} className="border-t border-hud-border/50" data-testid="pg-database-row">
                  <td className="px-3 py-1.5 font-medium">{d.name}</td>
                  <td className="tabular-nums">{fmtBytes(d.sizeBytes, t)}</td>
                  <td className="tabular-nums">{d.connections}</td>
                  <td className={`tabular-nums ${cacheClass(d.cacheHitPct)}`}>{fmtPct(d.cacheHitPct)}</td>
                  <td className="tabular-nums">{fmtNum(d.commits)}</td>
                  <td className="tabular-nums">{fmtNum(d.rollbacks)}</td>
                  <td className={`tabular-nums ${d.deadlocks > 0 ? 'text-hud-warn' : ''}`}>{fmtNum(d.deadlocks)}</td>
                  <td className="tabular-nums">{fmtBytes(d.tempBytes, t)}</td>
                  <td className="max-w-64 truncate text-xs text-hud-muted" title={d.extensions?.map((e) => `${e.name} ${e.version}`).join(', ') ?? ''}>{d.extensions ? (d.extensions.map((e) => e.name).join(', ') || '—') : t('overview.pending')}</td>
                </tr>))}
              {s.databases.length === 0 && <tr><td colSpan={9} className="px-3 py-2 text-hud-muted">{t('overview.noDatabases')}</td></tr>}
            </tbody>
          </table>
        </div>
      </HudPanel>
    </div>
  );
}
