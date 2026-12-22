import { useTranslation } from 'react-i18next';
import { HudPanel, Meter, Sparkline } from '@ologicos/sdk';
import ReplicaTopology from '../components/ReplicaTopology';
import { OP_KEYS, fmtBytes, fmtNum, fmtRate, fmtUptime, type Sample, type Snapshot } from '../useMongo';

const COLORS = { insert: 'text-hud-ok', query: 'text-hud-primary', update: 'text-hud-warn', delete: 'text-hud-danger' } as const;

export default function Overview({ snapshot, samples }: { snapshot: Snapshot; samples: Sample[] }) {
  const { t } = useTranslation('mod:mongodb-manager');
  const c = snapshot.connections; const cache = snapshot.cache;
  return (
    <div className="flex flex-col gap-3" data-testid="mongo-overview">
      {snapshot.alerts.length > 0 && (
        <ul role="alert" className="flex flex-col gap-1 text-sm" data-testid="mongo-alerts">
          {snapshot.alerts.map((a) => (
            <li key={`${a.kind}|${a.id}`} className={a.severity === 'critical' ? 'text-hud-danger' : 'text-hud-warn'}>
              {t(`alerts.${a.kind}`, { id: a.id, pct: a.pct, lag: a.lagSec, defaultValue: a.kind })}
            </li>))}
        </ul>)}
      <div className="grid gap-3 md:grid-cols-2">
        <HudPanel>
          <div className="flex flex-col gap-3 p-3">
            <Meter value={c?.pct ?? null} warn={85} label={t('stats.connections')} display={c ? `${fmtNum(c.current)} / ${fmtNum((c.current ?? 0) + (c.available ?? 0))}` : '—'} />
            <Meter value={cache?.pct ?? null} warn={95} label={t('stats.cache')} display={cache ? `${fmtBytes(cache.usedB, t)} / ${fmtBytes(cache.maxB, t)}` : '—'} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <div><dt className="text-hud-muted">{t('stats.version')}</dt><dd>{snapshot.version ?? '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.uptime')}</dt><dd>{fmtUptime(snapshot.uptimeSec, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.resident')}</dt><dd>{snapshot.mem?.residentMb == null ? '—' : fmtBytes(snapshot.mem.residentMb * 1048576, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.virtual')}</dt><dd>{snapshot.mem?.virtualMb == null ? '—' : fmtBytes(snapshot.mem.virtualMb * 1048576, t)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.dirty')}</dt><dd>{fmtNum(cache?.dirtyPages)}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.engine')}</dt><dd>{snapshot.storageEngine ?? '—'}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.netIn')}</dt><dd>{fmtBytes(snapshot.net.inBps, t)}/{t('unit.sec')}</dd></div>
              <div><dt className="text-hud-muted">{t('stats.netOut')}</dt><dd>{fmtBytes(snapshot.net.outBps, t)}/{t('unit.sec')}</dd></div>
            </dl>
          </div>
        </HudPanel>
        <HudPanel>
          <div className="flex flex-col gap-2 p-3">
            <span className="hud-label">{t('overview.opsPerSec')}</span>
            {OP_KEYS.map((k) => (
              <div key={k} className={COLORS[k]} data-testid={`mongo-ops-${k}`}>
                <div className="flex justify-between text-xs"><span>{t(`opcounter.${k}`)}</span><span className="tabular-nums text-hud-text">{fmtRate(snapshot.ops[k])} /{t('unit.sec')}</span></div>
                <Sparkline values={samples.map((s) => s.ops?.[k] ?? null)} min={0} label={t(`opcounter.${k}`)} height={28} />
              </div>))}
          </div>
        </HudPanel>
      </div>
      <HudPanel><div className="p-3"><ReplicaTopology rs={snapshot.replicaSet} /></div></HudPanel>
    </div>
  );
}
