import { useTranslation } from 'react-i18next';
import { fmtBytes, healthClass, pctClass, type Snapshot } from '../useCeph';

const Stat = ({ label, value, cls = 'text-hud-primary', id }: { label: string; value: string; cls?: string; id?: string }) => (
  <div className="rounded border border-hud-border bg-hud-surface p-3">
    <div className="text-xs text-hud-muted">{label}</div>
    <div className={`text-lg font-semibold ${cls}`} data-testid={id}>{value}</div>
  </div>
);

export default function Overview({ snapshot }: { snapshot: Snapshot }) {
  const { t } = useTranslation('mod:ceph');
  const { osd, mon, pg, capacity: cap, perf } = snapshot;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat id="ceph-health" label={t('stats.health')} value={snapshot.health ?? '—'} cls={healthClass(snapshot.health)} />
        <Stat label={t('stats.osd')} value={osd ? `${osd.up}/${osd.total} ${t('stats.up')}` : '—'} cls={osd && osd.up < osd.total ? 'text-hud-warn' : 'text-hud-ok'} />
        <Stat label={t('stats.mon')} value={mon ? `${mon.quorum}/${mon.total}` : '—'} cls={mon && mon.quorum < mon.total ? 'text-hud-warn' : 'text-hud-ok'} />
        <Stat label={t('stats.pg')} value={pg ? `${pg.clean}/${pg.total} ${t('stats.clean')}` : '—'} cls={pg && pg.clean < pg.total ? 'text-hud-warn' : 'text-hud-ok'} />
        <Stat id="ceph-capacity" label={t('stats.capacity')} value={cap?.usedPct != null ? `${cap.usedPct} % (${fmtBytes(cap.usedBytes)} / ${fmtBytes(cap.totalBytes)})` : '—'} cls={pctClass(cap?.usedPct)} />
        <Stat label={t('stats.read')} value={`${fmtBytes(perf?.readBytesSec)}/s · ${Math.round(perf?.readOpsSec ?? 0)} IOPS`} />
        <Stat label={t('stats.write')} value={`${fmtBytes(perf?.writeBytesSec)}/s · ${Math.round(perf?.writeOpsSec ?? 0)} IOPS`} />
      </div>
      <section>
        <h3 className="mb-1 text-sm text-hud-muted">{t('checks.title')}</h3>
        {snapshot.checks?.length ? (
          <ul className="flex flex-col gap-1" data-testid="ceph-checks">
            {snapshot.checks.map((c) => (
              <li key={c.code} className={`rounded border border-hud-border px-2 py-1 text-sm ${c.severity === 'HEALTH_ERR' ? 'text-hud-danger' : 'text-hud-warn'}`}>
                <span className="font-mono">{c.code}</span> — {c.message}
              </li>))}
          </ul>
        ) : <p className="text-sm text-hud-ok">{t('checks.none')}</p>}
      </section>
    </div>
  );
}
