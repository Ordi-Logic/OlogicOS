import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon, IconButton } from '@ologicos/sdk';
import { api, type ConvMeta, type Task } from '../api';

const TASK_STYLE: Record<Task['status'], { icon: string; tone: string }> = {
  pending: { icon: 'square', tone: 'text-hud-muted' },
  in_progress: { icon: 'play', tone: 'text-hud-primary' },
  done: { icon: 'check', tone: 'text-hud-ok' },
  failed: { icon: 'x', tone: 'text-hud-danger' },
};

export function TaskList({ tasks }: { tasks: Task[] }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [open, setOpen] = useState(true);
  if (!tasks.length) return null;
  const done = tasks.filter((x) => x.status === 'done').length;
  return (
    <div className="rounded-md border border-hud-border bg-hud-surface/70 text-xs" data-testid="task-list">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-2.5 py-1 text-left">
        <Icon name="list" size={13} />
        <span className="text-hud-text">{t('tasks.title', { done, total: tasks.length })}</span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} className="ml-auto" />
      </button>
      {open && (
        <ul className="max-h-32 space-y-1 overflow-auto border-t border-hud-border px-2.5 py-1.5">
          {tasks.map((x, i) => (
            <li key={i} className={`flex items-center gap-2 ${TASK_STYLE[x.status].tone}`} data-status={x.status}>
              <Icon name={TASK_STYLE[x.status].icon} size={12} />
              <span className={x.status === 'done' ? 'line-through' : ''}>{x.label}</span>
              <span className="sr-only">{t(`tasks.status.${x.status}`)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** État de la session au-dessus de la saisie : checklist, réveils programmés, autorisations en vigueur. */
export function SessionBar({ conversationId, meta, onChanged }: { conversationId: string | null; meta: ConvMeta; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:ologicos-copilot');
  const { tasks, followups, grants } = meta;
  if (!conversationId || (!tasks.length && !followups.length && !grants.length)) return null;
  const run = (p: Promise<unknown>) => { void p.catch(() => {}).finally(onChanged); };
  const when = (iso: string) => new Date(iso).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <div className="mb-2 grid gap-1.5" data-testid="session-bar">
      <TaskList tasks={tasks} />
      {followups.map((f) => (
        <div key={f.id} className="flex items-center gap-2 rounded-md border border-hud-accent bg-hud-accent/10 px-2.5 py-1 text-xs" data-testid="followup-chip" title={f.instruction}>
          <Icon name="bell" size={13} className="text-hud-primary" />
          <span className="min-w-0 flex-1 truncate">{t(f.kind === 'wait' ? 'followups.wait' : 'followups.timer', { when: when(f.dueAt), tool: f.tool })}</span>
          <IconButton icon="x" label={t('followups.cancel')} className="!h-6 !w-6" onClick={() => run(api.cancelFollowup(f.id))} />
        </div>
      ))}
      {grants.length > 0 && (
        <div className="flex items-center gap-2 rounded-md border border-hud-warn px-2.5 py-1 text-xs text-hud-warn" data-testid="grants-banner"
          title={grants.map((g) => `${g.tool} (${g.instances === '*' ? t('grants.allInstances') : t('grants.instances', { count: g.instances.length })})`).join('\n')}>
          <Icon name="shield" size={13} />
          <span className="min-w-0 flex-1 truncate">{t('grants.active', { count: grants.length })} <span className="font-mono">{grants.map((g) => g.tool).join(', ')}</span></span>
          <button type="button" className="shrink-0 underline" onClick={() => run(api.revokeGrants(conversationId))}>{t('grants.revoke')}</button>
        </div>
      )}
    </div>
  );
}
