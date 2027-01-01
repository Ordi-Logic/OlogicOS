import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../auth/session';
import { Button, Modal, inputClass } from '../../components/ui';
import { TOTP_FIELDS, TYPE_FIELDS, copyText, vaultApi, type Credential } from './api';

/** Révélation d'une entrée. La valeur ne vit que dans l'état de ce composant : elle disparaît à la fermeture. */
export function RevealDialog({ credential, onClose }: { credential: Credential; onClose: () => void }) {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<Record<string, string> | null>(null);
  const [needTotp, setNeedTotp] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const reveal = async () => {
    setBusy(true); setError(null);
    try {
      setPayload((await vaultApi.reveal(credential.id, code || undefined)).secretPayload);
      setCode('');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VAULT_TOTP_REQUIRED') setNeedTotp(true);
      else setError(e instanceof Error ? e.message : t('common.error'));
    } finally { setBusy(false); }
  };

  return (
    <Modal wide title={t('vault.reveal.title', { label: credential.label })} onClose={onClose}>
      <div className="flex flex-col gap-3" data-testid="vault-reveal">
        {!payload ? (
          <>
            <p className="text-sm text-hud-muted">{t('vault.reveal.audited')}</p>
            {needTotp && (
              <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{t('vault.reveal.totp')}</span>
                <input className={inputClass} value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && code.length === 6 && !busy) void reveal(); }} />
              </label>
            )}
          </>
        ) : (
          [...TYPE_FIELDS[credential.type], ...(credential.type === 'username_password' ? TOTP_FIELDS : [])].filter((f) => payload[f.key]).map((f) => (
            <div key={f.key} className="flex flex-col gap-1">
              <span className="hud-label">{t(`vault.fields.${f.key}`)}</span>
              <div className="flex items-start gap-2">
                <pre className="max-h-40 min-w-0 flex-1 select-all overflow-auto whitespace-pre-wrap break-all rounded-md border border-hud-border bg-hud-bg/40 p-2 text-xs">{payload[f.key]}</pre>
                <Button onClick={() => void copyText(payload[f.key]!).then((ok) => setCopied(ok ? f.key : null))}>{copied === f.key ? t('vault.copied') : t('vault.copy')}</Button>
              </div>
            </div>
          ))
        )}
        {error && <p role="alert" className="text-xs text-hud-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.close')}</Button>
          {!payload && <Button variant="primary" disabled={busy || (needTotp && code.length !== 6)} onClick={() => void reveal()}>{t('vault.reveal.action')}</Button>}
        </div>
      </div>
    </Modal>
  );
}
