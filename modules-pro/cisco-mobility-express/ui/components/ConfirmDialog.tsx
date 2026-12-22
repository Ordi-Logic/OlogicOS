import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';

/** Confirmation explicite avant une action à effet sur le contrôleur. Échap annule. */
export default function ConfirmDialog({ title, warning, confirmLabel, busy, error, disabled, onCancel, onConfirm, children }: {
  title: string; warning?: string; confirmLabel: string; busy?: boolean; error?: string; disabled?: boolean; onCancel: () => void; onConfirm: () => void; children?: ReactNode;
}) {
  const { t } = useTranslation('mod:cisco-mobility-express');
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-hud-bg/70 p-4" role="presentation" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="cme-confirm-title" className="hud-glass w-full max-w-md rounded-lg border border-hud-border p-4 shadow-hud-window" onClick={(e) => e.stopPropagation()}>
        <h3 id="cme-confirm-title" className="mb-2 text-hud-primary">{title}</h3>
        {warning && <p className="mb-3 text-sm text-hud-warn">{warning}</p>}
        {children}
        {error && <p role="alert" className="mb-2 text-sm text-hud-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>{t('cancel')}</Button>
          <button ref={ref} type="button" data-testid="cme-confirm" disabled={busy || disabled} onClick={onConfirm}
            className="inline-flex items-center justify-center rounded-md border border-transparent bg-hud-danger/90 px-3 py-1.5 text-sm font-medium text-hud-accent-contrast hover:brightness-110 disabled:opacity-50">{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
