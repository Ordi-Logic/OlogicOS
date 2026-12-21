import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, duoPush, duoStatus, login2fa, type SecondFactorMethods } from './session';
import { Button, inputClass } from '../components/ui';
import { Icon } from '../components/Icon';

/** Étape 2 de connexion : code à 6 chiffres (auto-validation, collage) ou code de secours, + « ce poste est sécurisé ». */
export function TwoFactorPrompt({ challengeToken, trustedDays, methods = { totp: true, duo: false }, onBack, onExpired }: { challengeToken: string; trustedDays: number; methods?: SecondFactorMethods; onBack: () => void; onExpired: () => void }) {
  const { t } = useTranslation();
  const [digits, setDigits] = useState<string[]>(Array(6).fill(''));
  const [duoMode, setDuoMode] = useState(methods.duo);
  const [pushRun, setPushRun] = useState(0); // incrémenté pour relancer la notification
  const [backup, setBackup] = useState(!methods.totp);
  const [backupCode, setBackupCode] = useState('');
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  useEffect(() => { (backup || duoMode ? undefined : refs.current[0])?.focus(); }, [backup, duoMode]);
  const trustRef = useRef(false);
  trustRef.current = trust && trustedDays > 0;

  // Duo Push : envoie la notification puis interroge le résultat toutes les 2 s (annulé au démontage / changement de mode).
  useEffect(() => {
    if (!duoMode) return;
    let stop = false;
    setError(null);
    const fail = (err: unknown) => {
      if (stop) return;
      if (err instanceof ApiError && (err.code === 'invalid_challenge' || err.code === 'too_many_attempts')) { onExpired(); return; }
      setError(err instanceof ApiError && err.status === 403 ? t('auth.twoFactor.duoNotAvailable') : t('auth.twoFactor.duoUnavailable'));
      setDuoMode(false);
    };
    void (async () => {
      try {
        await duoPush(challengeToken);
        while (!stop) {
          await new Promise((r) => setTimeout(r, 2000));
          if (stop) return;
          const st = await duoStatus(challengeToken, trustRef.current);
          if (st === 'deny') { setError(t('auth.twoFactor.duoDenied')); setDuoMode(false); return; }
          if (st === 'allow') return;
        }
      } catch (err) { fail(err); }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duoMode, pushRun, challengeToken]);

  async function submit(code: string) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await login2fa(challengeToken, code, trust && trustedDays > 0);
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'invalid_challenge' || err.code === 'too_many_attempts')) { onExpired(); return; }
      setError(err instanceof ApiError && err.status === 401 ? t('auth.twoFactor.invalidCode') : err instanceof ApiError && err.status === 429 ? t('auth.tooMany') : t('auth.generic'));
      setDigits(Array(6).fill('')); refs.current[0]?.focus();
    } finally { setBusy(false); }
  }

  function setAt(i: number, raw: string) {
    const v = raw.replace(/\D/g, '');
    if (!v) { setDigits((d) => d.map((x, k) => (k === i ? '' : x))); return; }
    const next = [...digits];
    v.slice(0, 6 - i).split('').forEach((c, k) => { next[i + k] = c; });
    setDigits(next);
    const last = Math.min(i + v.length, 5);
    refs.current[last]?.focus();
    if (next.every(Boolean)) void submit(next.join(''));
  }
  const onKey = (i: number, e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Backspace' && !digits[i] && i > 0) refs.current[i - 1]?.focus(); };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => { e.preventDefault(); setAt(0, e.clipboardData.getData('text')); };
  const onBackup = (e: FormEvent) => { e.preventDefault(); if (backupCode.trim()) void submit(backupCode.trim()); };

  return (
    <div className="animate-hud-in" aria-labelledby="twofa-title">
      <h2 id="twofa-title" className="mb-1 text-sm font-semibold tracking-wide text-hud-primary">{duoMode ? t('auth.twoFactor.duoTitle') : t('auth.twoFactor.title')}</h2>
      <p className="mb-4 text-xs text-hud-muted">{duoMode ? t('auth.twoFactor.duoHint') : backup ? t('auth.twoFactor.backupHint') : t('auth.twoFactor.hint')}</p>
      {duoMode ? (
        <div className="mb-3 flex items-center justify-center gap-2 py-3 text-sm text-hud-muted" role="status" aria-live="polite">
          <Icon name="shield" size={18} className="animate-pulse text-hud-accent" />{t('auth.twoFactor.duoSending')}
        </div>
      ) : backup ? (
        <form onSubmit={onBackup} className="mb-3">
          <input className={`${inputClass} text-center font-mono tracking-widest`} aria-label={t('auth.twoFactor.backupLabel')} autoFocus autoComplete="one-time-code" maxLength={16}
            placeholder="XXXX-XXXX" value={backupCode} onChange={(e) => setBackupCode(e.target.value)} />
          <Button type="submit" variant="primary" className="mt-3 w-full" disabled={busy || !backupCode.trim()}>{busy ? t('auth.submitting') : t('auth.twoFactor.verify')}</Button>
        </form>
      ) : (
        <div className="mb-3 flex justify-center gap-2" role="group" aria-label={t('auth.twoFactor.codeLabel')}>
          {digits.map((d, i) => (
            <input key={i} ref={(el) => { refs.current[i] = el; }} value={d} inputMode="numeric" pattern="[0-9]*" autoComplete={i === 0 ? 'one-time-code' : 'off'} maxLength={6}
              aria-label={t('auth.twoFactor.digit', { n: i + 1 })} disabled={busy}
              className="h-11 w-10 rounded-md border border-hud-border bg-hud-bg/40 text-center font-mono text-lg text-hud-text focus:border-hud-accent"
              onChange={(e) => setAt(i, e.target.value)} onKeyDown={(e) => onKey(i, e)} onPaste={onPaste} />
          ))}
        </div>
      )}
      {error && <p role="alert" className="mb-3 text-sm text-hud-danger">{error}</p>}
      {trustedDays > 0 && (
        <label className="mb-3 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} className="mt-0.5 accent-[var(--hud-accent)]" />
          <span><Icon name="shield" size={14} className="mr-1 inline text-hud-accent" />{t('auth.twoFactor.trust', { days: trustedDays })}</span>
        </label>
      )}
      <div className="flex flex-col gap-1">
        {duoMode && <button type="button" className="text-left text-xs text-hud-accent hover:underline" onClick={() => setPushRun((n) => n + 1)}>{t('auth.twoFactor.duoResend')}</button>}
        {duoMode && <button type="button" className="text-left text-xs text-hud-accent hover:underline" onClick={() => { setDuoMode(false); setBackup(!methods.totp); }}>{t('auth.twoFactor.duoUseCode')}</button>}
        {!duoMode && methods.duo && <button type="button" className="text-left text-xs text-hud-accent hover:underline" onClick={() => setDuoMode(true)}>{t('auth.twoFactor.useDuo')}</button>}
        {!duoMode && methods.totp && <button type="button" className="text-left text-xs text-hud-accent hover:underline" onClick={() => { setBackup((b) => !b); setError(null); }}>
          {backup ? t('auth.twoFactor.useApp') : t('auth.twoFactor.useBackup')}</button>}
        <button type="button" className="text-left text-xs text-hud-muted hover:underline" onClick={onBack}>{t('auth.twoFactor.back')}</button>
      </div>
    </div>
  );
}
