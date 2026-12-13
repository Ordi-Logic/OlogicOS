import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';

/** Confirmation obligatoire pour les actions qui coupent ou effacent (alimentation, purge du SEL). */
export default function ConfirmDialog({ title, warning, confirmLabel, busy, error, onConfirm, onCancel }: {
  title: string; warning: string; confirmLabel: string; busy?: boolean; error?: string; onConfirm: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation('mod:server-oob');
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-center justify-center bg-hud-bg/70 p-4" data-testid="oob-confirm">
      <div className="w-full max-w-md rounded-md border border-hud-danger bg-hud-surface p-4 shadow-hud-glow">
        <h3 className="mb-2 text-hud-danger">{title}</h3>
        <p className="mb-4 text-sm">{warning}</p>
        {error && <p role="alert" className="mb-3 text-sm text-hud-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm} autoFocus>{confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}
