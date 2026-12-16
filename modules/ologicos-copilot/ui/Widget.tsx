import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useInstances, useOpenWorkspace } from '@ologicos/sdk';
import { MODULE_ID } from './api';
import { PromptChips, PromptEditor, useQuickPrompts } from './components/QuickPrompts';

export interface WidgetProps { instanceId?: string; instanceIds?: string[]; mode: 'single' | 'aggregate'; compact?: boolean }

const CHIPS = ['health', 'updates', 'alerts'] as const;

/** Saisie rapide sur le bureau : ouvre le Workspace et lance l'analyse immédiatement. */
export default function Widget({ instanceId, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const { data = [] } = useInstances(MODULE_ID);
  const inst = data.find((i) => i.id === instanceId);
  const open = useOpenWorkspace();
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const { saved, save } = useQuickPrompts();
  const prompts = saved ?? CHIPS.map((k) => ({ label: t(`prompts.${k}.label`), text: t(`prompts.${k}.text`) }));
  const ask = (prompt?: string) => open(MODULE_ID, { instanceId, prompt, w: 980, h: 620 });
  const submit = (e: FormEvent) => { e.preventDefault(); const v = text.trim(); if (v) { ask(v); setText(''); } };

  if (editing) return <div className="flex h-full flex-col" data-testid="copilot-widget"><PromptEditor initial={prompts} onSave={save} onClose={() => setEditing(false)} /></div>;

  return (
    <div className={`flex h-full flex-col gap-2 ${compact ? 'p-2' : 'p-3'}`} data-testid="copilot-widget">
      <div className="flex items-center justify-between gap-2 text-xs text-hud-muted">
        <span className="truncate text-hud-primary">{inst?.name ?? '—'}</span>
        <span className="truncate">{inst ? `${String(inst.config.providerType ?? 'ollama')} · ${String(inst.config.modelName ?? '')}` : ''}</span>
      </div>
      <form onSubmit={submit} className="flex gap-2">
        <input className={inputClass} value={text} onChange={(e) => setText(e.target.value)} aria-label={t('widget.ask')} placeholder={t('widget.ask')} maxLength={2000} />
        <Button type="submit" variant="primary" disabled={!text.trim()}>{t('widget.send')}</Button>
      </form>
      {!compact && (
        <div className="min-h-0 overflow-auto">
          <PromptChips items={prompts} onPick={ask} onEdit={() => setEditing(true)} />
        </div>
      )}
      <Button className="mt-auto" onClick={() => ask()}>{t('widget.open')}</Button>
    </div>
  );
}
