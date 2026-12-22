import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import SnapshotDialog from '../components/SnapshotDialog';
import { base, errText, fmtBytes, post, useAction, type DatasetRow, type SnapRow, type Snapshot, type Task } from '../useTruenas';

const stateTone = (s: string) => (s === 'SUCCESS' ? 'text-hud-ok' : s === 'FAILED' || s === 'ERROR' ? 'text-hud-danger' : s === 'RUNNING' ? 'text-hud-primary' : 'text-hud-muted');

function TaskList({ instanceId, kind, tasks, canAct, onChanged }: { instanceId: string; kind: 'replication' | 'cloudsync'; tasks: Task[]; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:truenas');
  const { run, busy, error } = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const go = async (task: Task) => {
    const r = await run(() => post(`${base(instanceId)}/${kind}/${task.id}/run`));
    if (r) { setNotice(t('tasks.started', { name: task.name })); onChanged(); }
  };
  return (
    <section>
      <h3 className="mb-1 text-hud-primary">{t(`tasks.${kind}`)}</h3>
      {tasks.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
        <ul>
          {tasks.map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-2 border-t border-hud-border/40 py-1.5 text-sm" data-testid={`truenas-${kind}`}>
              <span className="truncate">{k.name}</span>
              <span className="flex items-center gap-3 text-xs">
                <span className="text-hud-muted">{k.lastRun ? t('tasks.lastRun', { date: new Date(k.lastRun).toLocaleString(i18n.language) }) : t('tasks.neverRun')}</span>
                <span className={stateTone(k.state)}>{t(`tasks.state.${k.state}`, { defaultValue: k.state })}</span>
                {canAct && <Button disabled={busy || k.state === 'RUNNING'} onClick={() => void go(k)}>{t('tasks.run')}</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {notice && <p role="status" className="text-xs text-hud-ok">{notice}</p>}
      {error && <p role="alert" className="text-xs text-hud-danger">{errText(t, error)}</p>}
    </section>
  );
}

export default function Snapshots({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot | null; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:truenas');
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [dataset, setDataset] = useState('');
  const [rows, setRows] = useState<SnapRow[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<SnapRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useAction();

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ snapshots: SnapRow[]; truncated: boolean }>(`${base(instanceId)}/snapshots${dataset ? `?dataset=${encodeURIComponent(dataset)}` : ''}`);
      setRows(r.snapshots); setTruncated(r.truncated); setFailed(null);
    } catch (e) { setFailed((e as { message?: string }).message ?? 'error'); }
  }, [instanceId, dataset]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let alive = true;
    apiFetch<{ datasets: DatasetRow[] }>(`${base(instanceId)}/datasets`).then((r) => { if (alive) setDatasets(r.datasets); }).catch(() => undefined);
    return () => { alive = false; };
  }, [instanceId]);

  const remove = async () => {
    if (!deleting) return;
    const r = await run(() => post(`${base(instanceId)}/snapshots/delete`, { snapshotId: deleting.id, confirm: deleting.id }));
    if (r) { setNotice(t('snapshots.deleted_ok', { id: deleting.id })); setDeleting(null); await load(); }
  };

  return (
    <div className="flex flex-col gap-5">
      <section>
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h3 className="text-hud-primary">{t('snapshots.title')}</h3>
          <select aria-label={t('snapshots.dataset')} className="rounded border border-hud-border bg-hud-surface px-2 py-1 text-sm" value={dataset} onChange={(e) => setDataset(e.target.value)}>
            <option value="">{t('snapshots.all')}</option>
            {datasets.map((d) => <option key={d.id} value={d.id}>{d.id}</option>)}
          </select>
          {canAct && dataset && <Button onClick={() => setCreating(true)}>{t('datasets.snapshot')}</Button>}
        </div>
        {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
        {(failed || error) && <p role="alert" className="text-sm text-hud-danger">{errText(t, failed ?? error)}</p>}
        {rows.length === 0 ? <p className="text-sm text-hud-muted">{t('none')}</p> : (
          <table className="w-full text-left text-xs">
            <thead className="text-hud-muted"><tr><th>{t('snapshots.dataset')}</th><th>{t('snapshots.name')}</th><th>{t('snapshots.created')}</th><th>{t('snapshots.used')}</th><th /></tr></thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="border-t border-hud-border/40" data-testid="truenas-snapshot-row">
                  <td>{s.dataset}</td><td>{s.name}</td><td>{s.created ? new Date(s.created).toLocaleString(i18n.language) : '—'}</td><td>{fmtBytes(s.used, i18n.language)}</td>
                  <td>{canAct && <Button onClick={() => setDeleting(s)}>{t('delete')}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {truncated && <p className="mt-1 text-xs text-hud-muted">{t('snapshots.truncated', { count: rows.length })}</p>}
      </section>
      <TaskList instanceId={instanceId} kind="replication" tasks={snapshot?.replication ?? []} canAct={canAct} onChanged={onChanged} />
      <TaskList instanceId={instanceId} kind="cloudsync" tasks={snapshot?.cloudsync ?? []} canAct={canAct} onChanged={onChanged} />
      {creating && dataset && <SnapshotDialog instanceId={instanceId} dataset={dataset} onCancel={() => setCreating(false)} onDone={(id) => { setCreating(false); setNotice(t('snapshots.created_ok', { id })); void load(); }} />}
      {deleting && <ConfirmDialog title={t('snapshots.deleteTitle')} warning={t('snapshots.deleteBody', { id: deleting.id })} confirmLabel={t('delete')} busy={busy} onConfirm={() => void remove()} onCancel={() => setDeleting(null)} />}
    </div>
  );
}
