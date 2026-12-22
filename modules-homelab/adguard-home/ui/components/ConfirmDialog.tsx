import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';

/** Confirmation simple pour les actions qui modifient le DNS (règle, suppression, synchronisation). */
export default function ConfirmDialog({ title, warning, confirmLabel, busy, onConfirm, onCancel }: {
  title: string; warning: string; confirmLabel: string; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation('mod:adguard-home');
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-center justify-center bg-hud-bg/70 p-4">
      <div className="w-full max-w-md rounded-md border border-hud-accent bg-hud-surface p-4 shadow-hud-glow">
        <h3 className="mb-2 text-hud-primary">{title}</h3>
        <p className="mb-4 break-words text-sm">{warning}</p>
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm} autoFocus>{confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}
