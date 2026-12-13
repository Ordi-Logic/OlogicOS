import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, Button } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, post, useAction, type Snapshot } from '../usePlex';

interface Task { name: string | null; title: string | null; description: string | null; interval: number | null; enabled: boolean | null }
type Pending = { kind: 'optimize' } | { kind: 'trash'; id: string; name: string };

export default function Maintenance({ instanceId, snapshot, instanceName, canAct }: { instanceId: string; snapshot: Snapshot; instanceName: string; canAct: boolean }) {
  const { t } = useTranslation('mod:plex');
  const { run, busy, error } = useAction();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    apiFetch<{ tasks: Task[] }>(`${base(instanceId)}/butler`).then((r) => { if (alive) setTasks(r.tasks); }, () => { if (alive) setTasks([]); });
    return () => { alive = false; };
  }, [instanceId]);
  const confirm = async () => {
    if (!pending) return;
    const url = pending.kind === 'optimize' ? `${base(instanceId)}/optimize` : `${base(instanceId)}/libraries/${pending.id}/empty-trash`;
    const r = await run(() => post(url));
    if (r) { setNotice(t('maint.done')); setPending(null); }
  };
  return (
    <div className="flex flex-col gap-4">
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {error && !pending && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      {canAct && (
        <section className="grid gap-3 md:grid-cols-2">
          <article className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-surface p-3">
            <h3 className="text-hud-primary">{t('maint.optimize')}</h3>
            <p className="text-xs text-hud-muted">{t('maint.optimizeDesc')}</p>
            <Button className="self-start" disabled={busy} onClick={() => { setNotice(null); setPending({ kind: 'optimize' }); }}>{t('maint.run')}</Button>
          </article>
          <article className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-surface p-3">
            <h3 className="text-hud-primary">{t('maint.trash')}</h3>
            <p className="text-xs text-hud-muted">{t('maint.trashDesc')}</p>
            <ul className="flex flex-col gap-1">
              {snapshot.libraries.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-2 text-sm"><span className="truncate">{l.title}</span>
                  <Button disabled={busy} onClick={() => { setNotice(null); setPending({ kind: 'trash', id: l.id, name: l.title }); }} aria-label={`${t('maint.trash')} — ${l.title}`}>{t('maint.run')}</Button></li>
              ))}
            </ul>
          </article>
        </section>
      )}
      <section aria-label={t('maint.butler')}>
        <h3 className="hud-label mb-2">{t('maint.butler')}</h3>
        {tasks === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : tasks.length === 0 ? <p className="text-sm text-hud-muted">{t('maint.butlerEmpty')}</p> : (
          <ul className="divide-y divide-hud-border/50 rounded-md border border-hud-border bg-hud-surface">
            {tasks.map((k) => (
              <li key={k.name ?? k.title} className="flex items-center justify-between gap-3 px-3 py-2 text-sm" data-testid="plex-task">
                <span className="min-w-0"><span className="block truncate">{k.title ?? k.name}</span><span className="block truncate text-xs text-hud-muted">{k.description}</span></span>
                <span className="shrink-0 text-xs text-hud-muted">{k.interval ? `${t('maint.every', { days: k.interval })} · ` : ''}<span className={k.enabled === false ? 'text-hud-warn' : 'text-hud-ok'}>{t(k.enabled === false ? 'maint.off' : 'maint.on')}</span></span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {pending && (
        <ConfirmDialog title={t(pending.kind === 'optimize' ? 'maint.optimize' : 'maint.trash')} confirmLabel={t('maint.run')} busy={busy} onCancel={() => setPending(null)} onConfirm={() => void confirm()}
          warning={pending.kind === 'optimize' ? t('maint.optimizeConfirm', { name: instanceName }) : t('maint.trashConfirm', { name: pending.name })} />
      )}
      {pending && error && <p role="alert" className="sr-only">{errText(t, error)}</p>}
    </div>
  );
}
