import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, Modal } from '../../components/ui';
import { copyText, vaultApi, type Credential } from './api';

/** Code TOTP courant. Pas de renouvellement automatique : chaque demande est inscrite au journal d'audit. */
export function TotpDialog({ credential, onClose }: { credential: Credential; onClose: () => void }) {
  const { t } = useTranslation();
  const { data, error, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['vault', 'totp', credential.id], queryFn: () => vaultApi.totpCode(credential.id),
    retry: false, gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const [now, setNow] = useState(Date.now);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const left = data ? Math.max(0, Math.ceil((dataUpdatedAt + data.remaining * 1000 - now) / 1000)) : 0;
  const code = data && left > 0 ? data.code : null;

  return (
    <Modal title={t('vault.totp.title', { label: credential.label })} onClose={onClose}>
      <div className="flex flex-col gap-3" data-testid="vault-totp">
        {code ? (
          <>
            <p className="select-all text-center font-mono text-3xl tracking-widest text-hud-primary" data-testid="vault-totp-code">{code}</p>
            <p className="text-center text-xs text-hud-muted">{t('vault.totp.expiresIn', { count: left })}</p>
          </>
        ) : (
          <p className="text-sm text-hud-muted">{isFetching ? t('common.loading') : data ? t('vault.totp.expired') : t('vault.totp.audited')}</p>
        )}
        {error && <p role="alert" className="text-xs text-hud-danger">{(error as Error).message}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.close')}</Button>
          {code
            ? <Button variant="primary" onClick={() => void copyText(code).then(setCopied)}>{copied ? t('vault.copied') : t('vault.copy')}</Button>
            : <Button variant="primary" disabled={isFetching} onClick={() => { setCopied(false); setNow(Date.now()); void refetch(); }}>{t('vault.totp.newCode')}</Button>}
        </div>
      </div>
    </Modal>
  );
}
