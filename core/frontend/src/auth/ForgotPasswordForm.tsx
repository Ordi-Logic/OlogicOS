import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, forgotPassword } from './session';
import { Button, inputClass } from '../components/ui';

/** Demande d'un lien de réinitialisation. Le message de confirmation est identique que le compte existe ou non. */
export function ForgotPasswordForm({ initialEmail, onBack }: { initialEmail: string; onBack: () => void }) {
  const { t } = useTranslation();
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await forgotPassword(email.trim()); setSent(true); } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? t('auth.tooMany') : t('auth.generic'));
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} data-testid="forgot-password">
      <h2 className="hud-label mb-3">{t('auth.reset.forgotTitle')}</h2>
      {sent ? <p role="status" className="mb-4 text-sm">{t('auth.reset.sent')}</p> : (<>
        <p className="mb-3 text-xs text-hud-muted">{t('auth.reset.forgotHint')}</p>
        <label className="mb-4 flex flex-col gap-1"><span className="hud-label">{t('auth.email')}</span>
          <input className={inputClass} type="email" autoComplete="username" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
        {error && <p role="alert" className="mb-3 text-sm text-hud-danger">{error}</p>}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>{t('auth.reset.send')}</Button>
      </>)}
      <button type="button" className="mt-3 w-full text-center text-xs text-hud-primary underline" onClick={onBack}>{t('auth.reset.back')}</button>
    </form>
  );
}
