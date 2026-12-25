import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, checkResetToken, resetPassword } from './session';
import { Button, inputClass } from '../components/ui';

type Step = 'checking' | 'form' | 'done' | 'invalid' | 'unreachable';

/** Page `/reset-password#token=…` : choisir un nouveau mot de passe, sans session. Le jeton est retiré de la barre d'adresse dès la lecture. */
export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  const [step, setStep] = useState<Step>('checking');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stepOf = (err: unknown): Step => (err instanceof ApiError && err.status === 400 ? 'invalid' : 'unreachable');

  useEffect(() => {
    window.history.replaceState(null, '', window.location.pathname);
    if (!token) { setStep('invalid'); return; }
    let live = true;
    checkResetToken(token).then(() => { if (live) setStep('form'); }).catch((err) => { if (live) setStep(stepOf(err)); });
    return () => { live = false; };
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) { setError(t('auth.reset.mismatch')); return; }
    setBusy(true); setError(null);
    try {
      await resetPassword(token, password);
      setStep('done');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'weak_password') setError(`${t('system.errors.weak_password')} ${err.details.map((d) => t(`system.pwRules.${d}`)).join(', ')}`);
      else if (err instanceof ApiError && err.code === 'invalid_token') setStep('invalid');
      else setError(err instanceof ApiError && err.status === 429 ? t('auth.tooMany') : t('auth.generic'));
    } finally { setBusy(false); }
  }

  return (
    <main className="hud-desktop grid h-full place-items-center p-4">
      <div className="hud-glass-strong hud-corners w-full max-w-sm rounded-xl border border-hud-border p-7 shadow-hud-glow">
        <h1 className="hud-label mb-4 text-center">{t('auth.reset.title')}</h1>
        {step === 'checking' && <p role="status" className="text-sm text-hud-muted">{t('common.loading')}</p>}
        {(step === 'invalid' || step === 'unreachable') && <p role="alert" className="text-sm text-hud-danger">{t(step === 'invalid' ? 'auth.reset.invalid' : 'auth.generic')}</p>}
        {step === 'done' && <p role="status" className="text-sm text-hud-ok">{t('auth.reset.done')}</p>}
        {step === 'form' && (
          <form onSubmit={submit}>
            <label className="mb-3 flex flex-col gap-1"><span className="hud-label">{t('auth.reset.newPassword')}</span>
              <input className={inputClass} type="password" autoComplete="new-password" required maxLength={512} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /></label>
            <label className="mb-4 flex flex-col gap-1"><span className="hud-label">{t('auth.reset.confirm')}</span>
              <input className={inputClass} type="password" autoComplete="new-password" required maxLength={512} value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
            {error && <p role="alert" className="mb-3 text-sm text-hud-danger">{error}</p>}
            <Button type="submit" variant="primary" className="w-full" disabled={busy}>{t('auth.reset.submit')}</Button>
          </form>
        )}
        {step !== 'checking' && <a className="mt-4 block text-center text-xs text-hud-primary underline" href="/">{t('auth.reset.back')}</a>}
      </div>
    </main>
  );
}
