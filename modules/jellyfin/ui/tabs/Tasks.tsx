import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import { base, errText, post, useAction, type Snapshot, type Task } from '../useJellyfin';

const statusClass = (s: string | null) => (s === 'Completed' ? 'text-hud-ok' : s === 'Failed' || s === 'Aborted' ? 'text-hud-danger' : 'text-hud-muted');

export default function Tasks({ instanceId, snapshot, canAct }: { instanceId: string; snapshot: Snapshot; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:jellyfin');
  const { run, busy, error } = useAction();
  const [tasks, setTasks] = useState<Task[]>(snapshot.tasks);
  const [notice, setNotice] = useState<string | null>(null);
  const load = () => apiFetch<{ tasks: Task[] }>(`${base(instanceId)}/tasks`).then((r) => setTasks(r.tasks), () => undefined);
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [instanceId]);
  useEffect(() => { setTasks(snapshot.tasks); }, [snapshot.tasks]);
  const start = async (k: Task) => {
    setNotice(null);
    const r = await run(() => post(`${base(instanceId)}/tasks/${encodeURIComponent(k.id)}/run`));
    if (r) { setNotice(t('tasks.started', { name: k.name ?? '' })); void load(); }
  };
  const sorted = [...tasks].sort((a, b) => Number(b.important) - Number(a.important));
  return (
    <div className="flex flex-col gap-3">
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <h3 className="hud-label">{t('tasks.title')}</h3>
      {sorted.length === 0 ? <p className="text-sm text-hud-muted">{t('tasks.empty')}</p> : (
        <ul className="divide-y divide-hud-border/50 rounded-md border border-hud-border bg-hud-surface">
          {sorted.map((k) => {
            const running = k.state !== 'Idle';
            return (
              <li key={k.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm" data-testid="jellyfin-task">
                <span className="min-w-0">
                  <span className="block truncate">{k.name}</span>
                  <span className="block truncate text-xs text-hud-muted">
                    {k.last ? t('tasks.lastRun', { time: k.last.endedAt ? new Date(k.last.endedAt).toLocaleString(i18n.language) : '—' }) : t('tasks.neverRun')}
                    {k.last?.status && <> · <span className={statusClass(k.last.status)}>{t(`tasks.status.${k.last.status}`, { defaultValue: k.last.status })}</span></>}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-3 text-xs">
                  <span className={running ? 'text-hud-warn' : 'text-hud-muted'}>{t(`tasks.state.${k.state}`, { defaultValue: k.state })}{running && k.progress !== null ? ` ${Math.round(k.progress)} %` : ''}</span>
                  {canAct && <Button disabled={busy || running} onClick={() => void start(k)} aria-label={`${t('tasks.run')} — ${k.name ?? ''}`}>{t('tasks.run')}</Button>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
