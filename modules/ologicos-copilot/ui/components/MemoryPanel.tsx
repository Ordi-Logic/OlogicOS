import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@ologicos/sdk';
import { api, type Memory } from '../api';

/** Notes retenues par l'assistant pour l'utilisateur connecté : consultation et suppression. */
export function MemoryPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [items, setItems] = useState<Memory[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    void api.memories().then((r) => { setItems(r.items); setFailed(false); }).catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);
  const remove = async (id: string) => { await api.removeMemory(id).catch(() => setFailed(true)); load(); };
  return (
    <aside className="absolute inset-y-0 right-0 z-20 flex w-72 max-w-[85%] flex-col border-l border-hud-border bg-hud-surface-strong shadow-hud-glow" aria-label={t('memory.title')} data-testid="memory-panel">
      <div className="flex items-center justify-between border-b border-hud-border px-3 py-2">
        <span className="hud-label">{t('memory.title')}</span>
        <IconButton icon="x" label={t('memory.close')} onClick={onClose} />
      </div>
      <p className="px-3 py-2 text-xs text-hud-muted">{t('memory.help')}</p>
      {failed && <p role="alert" className="px-3 text-xs text-hud-danger">{t('memory.failed')}</p>}
      <ul className="min-h-0 flex-1 space-y-1.5 overflow-auto px-3 pb-3">
        {items?.length === 0 && <li className="text-xs text-hud-muted">{t('memory.empty')}</li>}
        {items?.map((m) => (
          <li key={m.id} className="flex items-start gap-1 rounded-md border border-hud-border bg-hud-surface/70 px-2 py-1.5 text-xs">
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{m.text}</span>
            <IconButton icon="trash" label={t('memory.remove')} className="!h-6 !w-6" onClick={() => void remove(m.id)} />
          </li>
        ))}
      </ul>
    </aside>
  );
}
