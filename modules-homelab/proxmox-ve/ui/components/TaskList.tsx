import { useTranslation } from 'react-i18next';

interface Row { upid: string; node: string; type: string; vmid: number | null; status: string; ok: boolean; running: boolean; startedAt: string | null; instanceId?: string; instanceName?: string }

export default function TaskList({ tasks, multi, onSelect }: { tasks: Row[]; multi?: boolean; onSelect?: (t: Row) => void }) {
  const { t, i18n } = useTranslation('mod:proxmox-ve');
  if (!tasks.length) return <p className="p-3 text-sm text-hud-muted">{t('none')}</p>;
  return (
    <ul className="divide-y divide-hud-border/50 text-sm" data-testid="proxmox-tasks">
      {tasks.map((k) => (
        <li key={`${k.instanceId}/${k.upid}`} className="flex items-center justify-between gap-2 px-3 py-1.5">
          <button type="button" className="min-w-0 truncate text-left hover:text-hud-primary" disabled={!onSelect} onClick={() => onSelect?.(k)}>
            {multi && <span className="mr-2 text-hud-muted">{k.instanceName}</span>}
            {t(`tasks.types.${k.type}`, { defaultValue: k.type })}{k.vmid ? ` #${k.vmid}` : ''} <span className="text-hud-muted">· {k.node}</span>
          </button>
          <span className="flex shrink-0 items-center gap-2 text-xs">
            <span className="text-hud-muted">{k.startedAt ? new Date(k.startedAt).toLocaleString(i18n.language) : ''}</span>
            <span className={k.running ? 'text-hud-warn' : k.ok ? 'text-hud-ok' : 'text-hud-danger'}>{k.running ? t('tasks.running') : k.ok ? t('tasks.ok') : t('tasks.error')}</span>
          </span>
        </li>))}
    </ul>
  );
}
