import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '../components/ui';
import { restoreBackup, SETUP_STATUS_KEY, SetupError } from './api';

/** Reprise d'une installation existante à partir d'une sauvegarde complète, à la place de l'assistant. */
export function RestorePanel({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'restarting'>('idle');
  const [error, setError] = useState<string | null>(null);

  // Le serveur redémarre : on interroge le statut jusqu'à ce qu'il annonce une installation terminée (écran de connexion).
  useEffect(() => {
    if (state !== 'restarting') return;
    const id = setInterval(() => { void qc.invalidateQueries({ queryKey: SETUP_STATUS_KEY }); }, 1500);
    return () => clearInterval(id);
  }, [state, qc]);

  async function restore() {
    if (!file) return;
    setError(null); setState('sending');
    try {
      await restoreBackup(file, passphrase);
      setPassphrase(''); setState('restarting');
    } catch (e) {
      const code = e instanceof SetupError ? e.code : 'generic';
      setError(t(`wizard.restore.errors.${code}`, { defaultValue: t('wizard.restore.errors.generic') }));
      setState('idle');
    }
  }

  return (
    <details className="rounded-md border border-hud-border p-3">
      <summary className="cursor-pointer text-sm text-hud-primary">{t('wizard.restore.title')}</summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-xs text-hud-muted">{t('wizard.restore.intro')}</p>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('wizard.restore.file')}</span>
          <input type="file" accept=".olbk" className={inputClass} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <label className="flex flex-col gap-1"><span className="hud-label">{t('wizard.restore.passphrase')}</span>
          <input type="password" className={inputClass} value={passphrase} autoComplete="off" onChange={(e) => setPassphrase(e.target.value)} /></label>
        <div><Button disabled={disabled || !file || !passphrase || state !== 'idle'} onClick={() => void restore()}>{t('wizard.restore.action')}</Button></div>
        {state === 'sending' && <p role="status" className="text-xs text-hud-muted">{t('wizard.restore.sending')}</p>}
        {state === 'restarting' && <p role="status" className="text-xs text-hud-ok">{t('wizard.restore.restarting')}</p>}
        {error && <p role="alert" className="text-xs text-hud-danger">{error}</p>}
      </div>
    </details>
  );
}
