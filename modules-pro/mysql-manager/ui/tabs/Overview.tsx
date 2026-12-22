import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import { connClass, fmtBytes, fmtNum, fmtPct, fmtRate, fmtSec, fragClass, hitClass, type Database, type Sample, type Snapshot } from '../useMysql';

function Kpi({ label, value, tone = '', testId }: { label: string; value: string; tone?: string; testId?: string }) {
  return (
    <div className="rounded-md border border-hud-border bg-hud-surface px-3 py-2">
      <p className="hud-label">{label}</p>
      <p className={`text-xl tabular-nums ${tone}`} data-testid={testId}>{value}</p>
    </div>
  );
}

type SortKey = 'name' | 'sizeBytes' | 'fragPct' | 'tables';

export default function Overview({ snapshot: s, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:mysql-manager');
  const c = s.connections;
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'sizeBytes', dir: -1 });
  const dbs = useMemo<Database[]>(() => [...(s.databases ?? [])].sort((a, b) => (a[sort.key] > b[sort.key] ? 1 : a[sort.key] < b[sort.key] ? -1 : 0) * sort.dir), [s.databases, sort]);
  const th = (key: SortKey, label: string) => (
    <th className="px-3 py-1.5"><button type="button" className="hover:text-hud-primary" aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
      onClick={() => setSort((cur) => ({ key, dir: cur.key === key ? (cur.dir === 1 ? -1 : 1) : key === 'name' ? 1 : -1 }))}>{label}{sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</button></th>);
  const rep = s.replication;
  const gal = s.galera;
  return (
    <div className="flex flex-col gap-3" data-testid="my-overview">
      {s.alerts.length > 0 && (
        <ul role="alert" className="flex flex-col gap-1 text-sm" data-testid="my-alerts">
          {s.alerts.map((a) => (
            <li key={`${a.kind}|${a.id}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>
              {t(`alerts.${a.kind}`, { pct: (a.usedPct ?? a.hitPct) as number, connected: a.connected as number, max: a.max as number, thread: (a.blockingThread ?? a.id) as number | string, blocked: a.blocked as number, defaultValue: a.kind })}
            </li>))}
        </ul>)}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label={t('stats.connections')} value={c ? `${c.connected ?? '—'} / ${c.max ?? '—'}` : '—'} tone={connClass(c?.usedPct)} testId="my-kpi-connections" />
        <Kpi label={t('stats.qps')} value={fmtRate(s.perf.qps)} testId="my-kpi-qps" />
        <Kpi label={t('stats.hit')} value={fmtPct(s.innodb?.hitPct)} tone={hitClass(s.innodb?.hitPct)} testId="my-kpi-hit" />
        <Kpi label={t('stats.totalSize')} value={fmtBytes(s.totals.sizeBytes, t)} testId="my-kpi-size" />
        <Kpi label={t('stats.running')} value={fmtNum(c?.running)} />
        <Kpi label={t('stats.slowQueries')} value={fmtNum(s.perf.slowQueries)} tone={s.perf.slowPerSec ? 'text-hud-warn' : ''} />
        <Kpi label={t('stats.longRunning')} value={fmtNum(s.processes?.longRunning)} tone={s.processes?.longRunning ? 'text-hud-warn' : ''} testId="my-kpi-long" />
        <Kpi label={t('stats.blocked')} value={fmtNum(s.blocking?.count)} tone={s.blocking?.count ? 'text-hud-danger' : ''} testId="my-kpi-blocked" />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <HudPanel title={t('overview.charts')}>
          <div className="flex flex-col gap-3 p-3">
            <div className="text-hud-ok">
              <div className="flex justify-between text-xs"><span>{t('stats.qps')}</span><span className="tabular-nums text-hud-text">{fmtRate(s.perf.qps)} /{t('unit.sec')}</span></div>
              <Sparkline values={samples.map((x) => x.qps)} min={0} label={t('stats.qps')} height={36} />
            </div>
            <div className="text-hud-primary">
              <div className="flex justify-between text-xs"><span>{t('stats.connections')}</span><span className="tabular-nums text-hud-text">{c?.connected ?? '—'}</span></div>
              <Sparkline values={samples.map((x) => x.connections)} min={0} label={t('stats.connections')} height={36} />
            </div>
            <div className="text-hud-warn">
              <div className="flex justify-between text-xs"><span>{t('stats.running')}</span><span className="tabular-nums text-hud-text">{fmtNum(c?.running)}</span></div>
              <Sparkline values={samples.map((x) => x.running)} min={0} label={t('stats.running')} height={24} />
            </div>
          </div>
        </HudPanel>
        <HudPanel title={t('overview.server')}>
          <div className="flex flex-col gap-3 p-3">
            <Meter value={c?.usedPct ?? null} warn={80} label={t('stats.connectionsUsed')} display={c ? `${c.connected ?? '—'} / ${c.max ?? '—'}` : '—'} />
            <Meter value={s.innodb?.hitPct ?? null} warn={101} label={t('stats.hit')} display={fmtPct(s.innodb?.hitPct)} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <div><dt className="text-hud-muted">{t('stats.engine')}</dt><dd>{s.version ?? '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.hostname')}</dt><dd className="truncate">{s.hostname ?? '—'}{s.readOnly ? ` · ${t('overview.readOnlyServer')}` : ''}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.bufferPool')}</dt><dd>{fmtBytes(s.innodb?.bufferPoolBytes, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.pages')}</dt><dd className="tabular-nums">{s.innodb ? `${fmtNum(s.innodb.pagesFree)} / ${fmtNum(s.innodb.pagesTotal)}` : '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.traffic')}</dt><dd className="tabular-nums">{`↓ ${fmtBytes(s.perf.bytesInPerSec, t)}/${t('unit.sec')} · ↑ ${fmtBytes(s.perf.bytesOutPerSec, t)}/${t('unit.sec')}`}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.aborted')}</dt><dd className="tabular-nums">{`${fmtNum(c?.abortedConnects)} / ${fmtNum(c?.abortedClients)}`}</dd></div>
              {rep && <div className="col-span-2"><dt className="text-hud-muted">{t('stats.replication')}</dt>
                <dd data-testid="my-replication" className={rep.io === false || rep.sql === false ? 'text-hud-danger' : ''}>{`${rep.source ?? '—'} · IO ${rep.io === null ? '—' : rep.io ? t('yes') : t('no')} · SQL ${rep.sql === null ? '—' : rep.sql ? t('yes') : t('no')} · ${t('overview.lag')} ${fmtSec(rep.lagSec, t)}`}</dd></div>}
              {gal && <div className="col-span-2"><dt className="text-hud-muted">{t('stats.galera')}</dt>
                <dd data-testid="my-galera" className={gal.ready ? '' : 'text-hud-danger'}>{`${t('overview.nodes', { count: gal.size ?? 0 })} · ${gal.state ?? '—'} · ${gal.clusterStatus ?? '—'}`}</dd></div>}
            </dl>
          </div>
        </HudPanel>
      </div>
      <HudPanel title={t('overview.databases')}>
        <div className="overflow-auto">
          <table className="w-full text-sm" data-testid="my-databases">
            <thead><tr className="text-left text-hud-muted">
              {th('name', t('overview.name'))}{th('tables', t('overview.tables'))}<th>{t('overview.data')}</th><th>{t('overview.index')}</th>{th('sizeBytes', t('overview.size'))}{th('fragPct', t('overview.fragmentation'))}<th>{t('overview.charset')}</th><th>{t('overview.engines')}</th>
            </tr></thead>
            <tbody>
              {dbs.map((d) => (
                <tr key={d.name} className="border-t border-hud-border/50" data-testid="my-database-row">
                  <td className="px-3 py-1.5 font-medium">{d.name}</td>
                  <td className="tabular-nums">{d.tables}</td>
                  <td className="tabular-nums">{fmtBytes(d.dataBytes, t)}</td>
                  <td className="tabular-nums">{fmtBytes(d.indexBytes, t)}</td>
                  <td className="tabular-nums">{fmtBytes(d.sizeBytes, t)}</td>
                  <td className={`tabular-nums ${fragClass(d.fragPct)}`}>{fmtBytes(d.freeBytes, t)} · {fmtPct(d.fragPct)}</td>
                  <td className="text-xs text-hud-muted">{d.charset ?? '—'}</td>
                  <td className="text-xs text-hud-muted">{d.engines.join(', ') || '—'}</td>
                </tr>))}
              {dbs.length === 0 && <tr><td colSpan={8} className="px-3 py-2 text-hud-muted">{s.databases === null ? t('overview.pending') : t('overview.noDatabases')}</td></tr>}
            </tbody>
          </table>
        </div>
      </HudPanel>
    </div>
  );
}
