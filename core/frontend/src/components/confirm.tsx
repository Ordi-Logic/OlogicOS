import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, inputClass } from './ui';

interface Common { message: string; title?: string; confirmLabel?: string; danger?: boolean }
export interface ConfirmOptions extends Common { /** Texte à retaper pour activer la confirmation. */ expect?: string }
export interface PromptOptions extends Common { initial?: string }
type Pending = (ConfirmOptions & PromptOptions & { mode: 'confirm' | 'prompt' }) | null;

function Dialog({ o, onDone }: { o: NonNullable<Pending>; onDone: (value: string | null) => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(o.initial ?? '');
  const withInput = o.mode === 'prompt' || o.expect !== undefined;
  const ready = o.expect !== undefined ? value === o.expect : o.mode !== 'prompt' || value.trim() !== '';
  return (
    <Modal title={o.title ?? o.confirmLabel ?? t('common.confirm')} onClose={() => onDone(null)}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ready) onDone(value); }}>
        <label className="flex flex-col gap-2 text-sm text-hud-text">
          <span className="break-words">{o.message}</span>
          {withInput && <input data-testid="confirm-input" className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" />}
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => onDone(null)}>{t('common.cancel')}</Button>
          <Button type="submit" data-testid="confirm-ok" variant={o.danger ? 'danger' : 'primary'} disabled={!ready}>{o.confirmLabel ?? t('common.confirm')}</Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Remplace `window.confirm` / `window.prompt` par une modale thémée et traduite.
 * `const { confirm, prompt, dialog } = useConfirm();` — rendre `{dialog}`, puis `if (await confirm({ message })) …`.
 */
export function useConfirm(): { confirm: (o: ConfirmOptions) => Promise<boolean>; prompt: (o: PromptOptions) => Promise<string | null>; dialog: ReactNode } {
  const [pending, setPending] = useState<Pending>(null);
  const resolver = useRef<((v: string | null) => void) | null>(null);
  const settle = useCallback((v: string | null) => { resolver.current?.(v); resolver.current = null; setPending(null); }, []);
  // Composant démonté ou nouvelle demande : la précédente est refusée, jamais confirmée.
  useEffect(() => () => { resolver.current?.(null); }, []);
  const ask = useCallback((o: NonNullable<Pending>) => new Promise<string | null>((resolve) => { resolver.current?.(null); resolver.current = resolve; setPending(o); }), []);
  const confirm = useCallback(async (o: ConfirmOptions) => (await ask({ ...o, mode: 'confirm' })) !== null, [ask]);
  const prompt = useCallback((o: PromptOptions) => ask({ ...o, mode: 'prompt' }), [ask]);
  return { confirm, prompt, dialog: pending ? <Dialog o={pending} onDone={settle} /> : null };
}
