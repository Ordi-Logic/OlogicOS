import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button, Meter, Sparkline } from '@ologicos/sdk';
import SnapshotDialog from '../components/SnapshotDialog';
import { base, errText, fmtBytes, poolTone, post, useAction, type DatasetRow, type Pool, type Snapshot } from '../useTruenas';

const GROUPS = ['data', 'cache', 'log', 'spare', 'special', 'dedup'] as const;
const GROUP_KEY = { data: 'vdevData', cache: 'vdevCache', log: 'vdevLog', spare: 'vdevSpare', special: 'vdevSpecial', dedup: 'vdevDedup' } as const;

function PoolCard({ instanceId, pool, canAct, onChanged }: { instanceId: string; pool: Pool; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:truenas');
  const { run, busy, error } = useAction();
  const [history, setHistory] = useState<number[]>([]);
  useEffect(() => {
    let alive = true;
    apiFetch<{ points: { pct: number | null }[] }>(`${base(instanceId)}/pool-history?pool=${encodeURIComponent(pool.name)}&days=7`)
      .then((r) => { if (alive) setHistory(r.points.map((p) => p.pct ?? 0)); }).catch(() => undefined);
    return () => { alive = false; };
  }, [instanceId, pool.name]);
  const scan = pool.scan; const scrubbing = scan?.state === 'SCANNING' && scan.function === 'SCRUB';
  const scrub = async () => { if (pool.id === null) return; await run(() => post(`${base(instanceId)}/pools/${pool.id}/scrub`, { action: scrubbing ? 'stop' : 'start' })); onChanged(); };
  return (
    <article className="rounded-md border border-hud-border bg-hud-surface p-3" data-testid="truenas-pool-card">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-hud-primary">{pool.name}</h3>
        <span className={`rounded border px-1.5 text-xs ${poolTone(pool.status)}`}>{t(`pool.status.${pool.status}`, { defaultValue: pool.status })}</span>
      </header>
      <Meter value={pool.pct} warn={85} label={t('pool.capacity')} display={`${fmtBytes(pool.allocated, i18n.language)} / ${fmtBytes(pool.size, i18n.language)} (${pool.pct ?? '—'} %)`} />
      <p className="mt-1 flex justify-between text-xs text-hud-muted">
        <span>{t('pool.free', { value: fmtBytes(pool.free, i18n.language) })}</span>
        {pool.fragmentation !== null && <span>{t('pool.fragmentation', { value: pool.fragmentation })}</span>}
      </p>
      {history.length > 1 && <div className="mt-2 text-hud-primary"><Sparkline values={history} min={0} max={100} label={t('pool.history')} /></div>}
      <h4 className="hud-label mt-3">{t('pool.topology')}</h4>
      <ul className="text-xs">
        {GROUPS.flatMap((g) => pool.topology[g].map((v, i) => (
          <li key={`${g}${i}`} className="flex justify-between gap-2 border-t border-hud-border/40 py-0.5">
            <span>{t(`pool.${GROUP_KEY[g]}`)} · {v.type}</span>
            <span className="truncate text-hud-muted">{v.disks.join(', ')}</span>
            <span className={v.status && v.status !== 'ONLINE' ? 'text-hud-danger' : 'text-hud-ok'}>{v.status ?? '—'}</span>
          </li>
        )))}
      </ul>
      <h4 className="hud-label mt-3">{t('pool.scrub')}</h4>
      <p className="text-xs" data-testid="truenas-scrub">
        {scrubbing ? t('pool.scrubRunning', { pct: Math.round(scan?.percentage ?? 0) })
          : scan?.end ? t('pool.scrubDone', { date: new Date(scan.end).toLocaleDateString(i18n.language), errors: scan.errors }) : t('pool.scrubNever')}
      </p>
      {scrubbing && <Meter value={scan?.percentage ?? 0} warn={101} label={t('pool.scrub')} />}
      {canAct && <Button className="mt-2" disabled={busy || pool.id === null} onClick={() => void scrub()}>{scrubbing ? t('pool.scrubStop') : t('pool.scrubStart')}</Button>}
      {error && <p role="alert" className="mt-1 text-xs text-hud-danger">{errText(t, error)}</p>}
    </article>
  );
}

export default function Pools({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot | null; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:truenas');
  const [datasets, setDatasets] = useState<DatasetRow[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    apiFetch<{ datasets: DatasetRow[] }>(`${base(instanceId)}/datasets`).then((r) => { if (alive) setDatasets(r.datasets); }).catch((e: { message?: string }) => { if (alive) setFailed(e.message ?? 'error'); });
    return () => { alive = false; };
  }, [instanceId]);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {(snapshot?.pools ?? []).map((p) => <PoolCard key={p.name} instanceId={instanceId} pool={p} canAct={canAct} onChanged={onChanged} />)}
      </div>
      <section>
        <h3 className="mb-2 text-hud-primary">{t('datasets.title')}</h3>
        {notice && <p role="status" className="mb-2 text-sm text-hud-ok">{notice}</p>}
        {failed ? <p role="alert" className="text-sm text-hud-danger">{errText(t, failed)}</p> : !datasets ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
          <table className="w-full text-left text-xs">
            <thead className="text-hud-muted"><tr>
              <th>{t('datasets.name')}</th><th>{t('datasets.type')}</th><th>{t('datasets.used')}</th><th>{t('datasets.available')}</th><th>{t('datasets.quota')}</th><th>{t('datasets.compression')}</th><th>{t('datasets.ratio')}</th><th />
            </tr></thead>
            <tbody>
              {datasets.map((d) => (
                <tr key={d.id} className="border-t border-hud-border/40" data-testid="truenas-dataset-row">
                  <td style={{ paddingLeft: `${(d.id.split('/').length - 1) * 1.25}rem` }}>{d.id.split('/').pop()}</td>
                  <td>{t(`datasets.${d.type}`)}</td><td>{fmtBytes(d.used, i18n.language)}</td><td>{fmtBytes(d.available, i18n.language)}</td>
                  <td>{d.quota ? fmtBytes(d.quota, i18n.language) : '—'}</td><td>{d.compression ?? '—'}</td><td>{d.compressRatio !== null ? `${d.compressRatio}x` : '—'}</td>
                  <td>{canAct && <Button onClick={() => setTarget(d.id)}>{t('datasets.snapshot')}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {target && <SnapshotDialog instanceId={instanceId} dataset={target} onCancel={() => setTarget(null)} onDone={(id) => { setTarget(null); setNotice(t('snapshots.created_ok', { id })); }} />}
    </div>
  );
}
