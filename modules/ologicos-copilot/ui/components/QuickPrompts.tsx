import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, inputClass, useIsPocket } from '@ologicos/sdk';
import { api, type QuickPrompt } from '../api';

const CHANGED = 'ologicos-copilot:prompts-changed';
const MAX_PROMPTS = 12;

/** Prompts rapides de l'utilisateur connecté (`null` = jamais personnalisés : les suggestions par défaut s'appliquent). */
export function useQuickPrompts() {
  const [saved, setSaved] = useState<QuickPrompt[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => { void api.prompts().then((r) => { if (alive) setSaved(Array.isArray(r?.items) ? r.items : null); }).catch(() => {}); };
    load();
    window.addEventListener(CHANGED, load);
    return () => { alive = false; window.removeEventListener(CHANGED, load); };
  }, []);
  const save = useCallback(async (items: QuickPrompt[] | null) => {
    await api.setPrompts(items);
    setSaved(items);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  return { saved, save };
}

export function PromptChips({ items, disabled, centered, onPick, onEdit }: {
  items: QuickPrompt[]; disabled?: boolean; centered?: boolean; onPick: (text: string) => void; onEdit: () => void;
}) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const pocket = useIsPocket();
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${centered ? 'justify-center' : ''}`} role="group" aria-label={t('widget.suggestions')} data-testid="copilot-prompts">
      {items.map((p, i) => (
        <button key={i} type="button" disabled={disabled} title={p.text} className={`max-w-full truncate rounded-full border border-hud-border text-hud-primary transition hover:border-hud-accent hover:bg-hud-accent/15 disabled:opacity-50 ${pocket ? 'min-h-11 px-4 text-sm' : 'px-2.5 py-1 text-xs'}`} onClick={() => onPick(p.text)}>
          {p.label}
        </button>
      ))}
      <IconButton icon="edit" label={t('myPrompts.edit')} className={pocket ? '!h-11 !w-11' : ''} onClick={onEdit} />
    </div>
  );
}

export function PromptEditor({ initial, onSave, onClose }: {
  initial: QuickPrompt[]; onSave: (items: QuickPrompt[] | null) => Promise<void>; onClose: () => void;
}) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [items, setItems] = useState<QuickPrompt[]>(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const patch = (i: number, p: Partial<QuickPrompt>) => setItems((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const valid = items.every((x) => x.label.trim() && x.text.trim());
  const commit = async (value: QuickPrompt[] | null) => {
    setBusy(true); setFailed(false);
    try { await onSave(value); onClose(); } catch { setFailed(true); setBusy(false); }
  };
  return (
    <form className="flex min-h-0 flex-1 flex-col gap-2 p-3" data-testid="copilot-prompts-editor" onSubmit={(e) => { e.preventDefault(); if (valid && !busy) void commit(items.map((x) => ({ label: x.label.trim(), text: x.text.trim() }))); }}>
      <div>
        <h3 className="text-sm font-medium text-hud-primary">{t('myPrompts.title')}</h3>
        <p className="text-xs text-hud-muted">{t('myPrompts.help')}</p>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto">
        {items.map((p, i) => (
          <fieldset key={i} className="space-y-1.5 rounded-md border border-hud-border p-2">
            <div className="flex items-center gap-1">
              <input className={inputClass} value={p.label} maxLength={60} aria-label={t('myPrompts.label', { n: i + 1 })} placeholder={t('myPrompts.labelPlaceholder')} onChange={(e) => patch(i, { label: e.target.value })} />
              <IconButton icon="trash" label={t('myPrompts.remove', { n: i + 1 })} className="shrink-0 hover:!text-hud-danger" onClick={() => setItems((l) => l.filter((_, j) => j !== i))} />
            </div>
            <textarea className={`${inputClass} resize-y`} rows={2} value={p.text} maxLength={2000} aria-label={t('myPrompts.text', { n: i + 1 })} placeholder={t('myPrompts.textPlaceholder')} onChange={(e) => patch(i, { text: e.target.value })} />
          </fieldset>
        ))}
        {items.length < MAX_PROMPTS && <Button onClick={() => setItems((l) => [...l, { label: '', text: '' }])}>{t('myPrompts.add')}</Button>}
      </div>
      {failed && <p role="alert" className="text-xs text-hud-danger">{t('myPrompts.failed')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button className="mr-auto" disabled={busy} onClick={() => void commit(null)}>{t('myPrompts.reset')}</Button>
        <Button disabled={busy} onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!valid || busy}>{t('save')}</Button>
      </div>
    </form>
  );
}
