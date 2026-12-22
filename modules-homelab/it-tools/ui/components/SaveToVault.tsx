import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, apiFetch, Button, Icon, inputClass, useAuthRole } from '@ologicos/sdk';
import { ErrorBox, Field } from './common';

type Secret =
  | { type: 'username_password'; password: string }
  | { type: 'ssh_key'; privateKey: string; publicKey: string };

/** Enregistre la valeur générée dans le coffre-fort du cœur. Envoi uniquement sur clic explicite ; admin et operator. */
export function SaveToVault({ secret }: { secret: Secret }) {
  const { t } = useTranslation('mod:it-tools');
  const allowed = useAuthRole(['admin', 'operator']);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [username, setUsername] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'saved'>('idle');
  const [error, setError] = useState('');
  if (!allowed) return null;

  const save = async () => {
    setState('busy'); setError('');
    const { type, ...values } = secret;
    try {
      await apiFetch('/api/vault/credentials', { method: 'POST', json: { type, label: label.trim(), secretPayload: { username: username.trim(), ...values } } });
      setState('saved'); setOpen(false);
    } catch (e) {
      setState('idle');
      setError(t(e instanceof ApiError && e.status === 403 ? 'errors.forbidden' : 'vault.failed'));
    }
  };

  if (state === 'saved') return <p role="status" className="flex items-center gap-1.5 text-xs text-hud-ok"><Icon name="check" size={14} />{t('vault.saved')}</p>;
  if (!open) return <div><Button onClick={() => setOpen(true)}><Icon name="lock" size={14} />{t('vault.button')}</Button></div>;
  return (
    <form className="flex flex-col gap-2 rounded-md border border-hud-border bg-hud-bg/40 p-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field label={t('vault.label')}><input className={inputClass} value={label} maxLength={120} autoFocus onChange={(e) => setLabel(e.target.value)} /></Field>
      <Field label={t('vault.username')}><input className={inputClass} value={username} maxLength={256} autoComplete="off" onChange={(e) => setUsername(e.target.value)} /></Field>
      <ErrorBox>{error}</ErrorBox>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={state === 'busy' || !label.trim() || !username.trim()}>{t('vault.confirm')}</Button>
        <Button onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
