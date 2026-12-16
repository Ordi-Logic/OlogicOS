import { useTranslation } from 'react-i18next';
import { Button, IconButton, InstancePicker } from '@ologicos/sdk';
import { MODULE_ID, type ConvSummary } from '../api';

export function Sidebar({ conversations, currentId, instanceId, onInstance, onSelect, onNew, onDelete, toolCount, sessionCount, busy, wide = false }: {
  conversations: ConvSummary[]; currentId: string | null; instanceId?: string; onInstance: (id: string | undefined) => void;
  onSelect: (id: string) => void; onNew: () => void; onDelete: (id: string) => void; toolCount: number | null; sessionCount: number | null; busy: boolean; wide?: boolean;
}) {
  const { t } = useTranslation('mod:ologicos-copilot');
  return (
    <aside className={`flex shrink-0 flex-col gap-2 border-r border-hud-border p-2 ${wide ? 'w-full' : 'w-52'}`} aria-label={t('sidebar.label')}>
      <Button variant="primary" onClick={onNew} disabled={busy}>{t('sidebar.new')}</Button>
      <label className="flex flex-col gap-1 text-xs"><span className="hud-label">{t('sidebar.model')}</span>
        <InstancePicker moduleId={MODULE_ID} value={instanceId} onChange={onInstance} /></label>
      <span className="w-fit rounded-full border border-hud-accent px-2 py-0.5 text-xs text-hud-primary" data-testid="tool-count">
        {toolCount === null ? '…' : t('sidebar.tools', { count: toolCount })}
      </span>
      {sessionCount !== null && (
        <span className="w-fit rounded-full border border-hud-border px-2 py-0.5 text-xs text-hud-text" data-testid="session-tool-count" title={t('sidebar.sessionToolsHint')}>
          {t('sidebar.sessionTools', { count: sessionCount })}
        </span>
      )}
      <div className="hud-label mt-1">{t('sidebar.history')}</div>
      <ul className="min-h-0 flex-1 overflow-auto">
        {conversations.length === 0 && <li className="text-xs text-hud-muted">{t('sidebar.empty')}</li>}
        {conversations.map((c) => (
          <li key={c.id} className={`group flex items-center gap-1 rounded px-1.5 py-1 text-xs ${c.id === currentId ? 'bg-hud-accent/20 text-hud-primary' : 'text-hud-text hover:bg-hud-accent/10'}`}>
            <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => onSelect(c.id)} title={c.title}>{c.title}</button>
            {c.attention && <span role="img" className="h-2 w-2 shrink-0 rounded-full bg-hud-warn hud-pulse" aria-label={t('sidebar.attention')} title={t('sidebar.attention')} data-testid="conv-attention" />}
            <IconButton icon="trash" label={t('sidebar.delete')} className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => onDelete(c.id)} />
          </li>
        ))}
      </ul>
    </aside>
  );
}
