import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';

/** Confirmation forte : l'utilisateur doit saisir le mot attendu (le serveur l'exige aussi). */
export default function ConfirmDialog({ title, warning, word, confirmLabel, busy, onConfirm, onCancel }: {
  title: string; warning: string; word: string; confirmLabel: string; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation('mod:opnsense');
  const [typed, setTyped] = useState('');
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-center justify-center bg-hud-bg/70 p-4">
      <div className="w-full max-w-md rounded-md border border-hud-danger bg-hud-surface p-4 shadow-hud-glow">
        <h3 className="mb-2 text-hud-danger">{title}</h3>
        <p className="mb-3 text-sm">{warning}</p>
        <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('reboot.confirmLabel', { word })}</span>
          <input className={inputClass} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" disabled={typed !== word || busy} onClick={onConfirm}>{confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}
