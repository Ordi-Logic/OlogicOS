import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, fetchLoginProviders, logout, unlock, useAuth, type LoginProvider } from './session';
import { Button, inputClass } from '../components/ui';
import { Icon } from '../components/Icon';

/**
 * Saisie du mot de passe pour lever le verrou. Plein écran opaque (session verrouillée) ou dialogue au-dessus du
 * Kiosque (`onCancel` fourni). Le serveur reste seul juge : cet écran ne débloque rien par lui-même.
 */
export function LockScreen({ onCancel }: { onCancel?: () => void }) {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const external = !!user?.authSource && user.authSource !== 'local';
  const [provider, setProvider] = useState<LoginProvider | null | undefined>(external ? undefined : null);
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState(user?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!external) return;
    void fetchLoginProviders().then((list) => setProvider(list.find((p) => p.id === user?.authSource) ?? null));
  }, [external, user?.authSource]);

  useEffect(() => {
    if (!onCancel) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  if (!user) return null;
  const oidc = provider?.type === 'oidc';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await unlock(password, provider?.type === 'ldap' ? username : undefined);
    } catch (err) {
      setPassword('');
      const code = err instanceof ApiError ? err.code : undefined;
      if (code === 'invalid_password') setError(t('lock.invalid', { count: Number((err as ApiError).body.attemptsLeft ?? 0) }));
      else setError(t(err instanceof ApiError && err.status === 429 ? 'lock.tooMany' : 'lock.error'));
    } finally { setBusy(false); }
  }

  return (
    <div className={`fixed inset-0 z-[9900] grid place-items-center p-4 ${onCancel ? 'backdrop-blur-sm' : 'hud-desktop'}`} role="dialog" aria-modal="true" aria-labelledby="lock-title" data-testid="lock-screen">
      <form onSubmit={(e) => void submit(e)} className="hud-glass-strong flex w-full max-w-sm flex-col gap-3 rounded-xl border border-hud-border p-6 shadow-hud-glow">
        <h2 id="lock-title" className="flex items-center gap-2 text-lg text-hud-primary"><Icon name="lock" size={20} />{t(onCancel ? 'lock.kioskTitle' : 'lock.title')}</h2>
        <p className="truncate text-sm text-hud-muted">{user.displayName ?? user.email}</p>
        {oidc ? (
          <>
            <p className="text-sm">{t('lock.oidcHint', { name: provider.name })}</p>
            <Button type="button" variant="primary" onClick={() => window.location.assign(`/api/auth/oidc/${encodeURIComponent(provider.id)}/start`)}>{t('lock.oidcButton', { name: provider.name })}</Button>
          </>
        ) : (
          <>
            {provider?.type === 'ldap' && (
              <label className="flex flex-col gap-1 text-sm">{t('lock.username')}
                <input className={inputClass} value={username} autoComplete="username" maxLength={254} onChange={(e) => setUsername(e.target.value)} />
              </label>
            )}
            <label className="flex flex-col gap-1 text-sm">{t('lock.password')}
              <input type="password" className={inputClass} value={password} autoComplete="current-password" maxLength={512} autoFocus onChange={(e) => setPassword(e.target.value)} data-testid="lock-password" />
            </label>
            <Button type="submit" variant="primary" disabled={busy || !password || provider === undefined} data-testid="lock-submit">{t('lock.unlock')}</Button>
          </>
        )}
        {error && <p role="alert" className="text-sm text-hud-danger">{error}</p>}
        <div className="flex justify-between gap-2 text-xs text-hud-muted">
          <button type="button" className="hover:text-hud-primary" onClick={() => void logout()}>{t('lock.switchUser')}</button>
          {onCancel && <button type="button" className="hover:text-hud-primary" onClick={onCancel}>{t('lock.cancel')}</button>}
        </div>
      </form>
    </div>
  );
}
