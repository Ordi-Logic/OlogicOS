import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, fetchLoginProviders, fetchPasswordResetByEmail, login, serviceSsoLogin, type LoginProvider, type SecondFactorMethods } from './session';
import { ssoParams } from './SsoPage';
import { rememberAuthorize } from './AuthorizePage';
import { LOCALES, setLanguage } from '../i18n';
import { Button, inputClass } from '../components/ui';
import { TwoFactorPrompt } from './TwoFactorPrompt';
import { ForgotPasswordForm } from './ForgotPasswordForm';

export function LoginScreen() {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Arrivée depuis un site qui demande le portail : un compte de service (sans console) peut s'y identifier par un lien dédié.
  const sso = window.location.pathname === '/sso' ? ssoParams(window.location.search) : null;
  const [service, setService] = useState(false);
  const [challenge, setChallenge] = useState<{ token: string; days: number; methods: SecondFactorMethods } | null>(null);
  // Fournisseurs externes : LDAP/AD (identifiant + mot de passe, choisi dans la liste) et OIDC (redirection).
  const [providers, setProviders] = useState<LoginProvider[]>([]);
  const [source, setSource] = useState('local');
  const [canReset, setCanReset] = useState(false);
  const [forgot, setForgot] = useState(false);
  const ldap = providers.filter((p) => p.type === 'ldap');
  const oidc = providers.filter((p) => p.type === 'oidc');
  const external = ldap.some((p) => p.id === source);
  useEffect(() => {
    let live = true;
    void fetchLoginProviders().then((p) => { if (live) { setProviders(p); const last = localStorage.getItem('ologicos_login_source'); if (last && p.some((x) => x.type === 'ldap' && x.id === last)) setSource(last); } });
    void fetchPasswordResetByEmail().then((ok) => { if (live) setCanReset(ok); });
    // Retour d'un fournisseur OIDC en échec : `?auth_error=<code>`.
    const code = new URLSearchParams(window.location.search).get('auth_error');
    if (code) { setError(t(`auth.providerErrors.${code}`, { defaultValue: t('auth.invalid') })); window.history.replaceState(null, '', window.location.pathname); }
    return () => { live = false; };
  }, [t]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (service && sso) {
        const url = await serviceSsoLogin(email.trim(), password, sso);
        if (/^https?:\/\//i.test(url)) { window.location.replace(url); return; }
        throw new Error('bad redirect');
      }
      const r = await login(email.trim(), password, external ? source : undefined);
      try { localStorage.setItem('ologicos_login_source', external ? source : 'local'); } catch { /* stockage indisponible */ }
      if (r.requires2FA) { setPassword(''); setChallenge({ token: r.challengeToken, days: r.trustedDeviceDays, methods: r.methods }); }
    } catch (err) {
      setError(err instanceof ApiError ? (err.status === 401 ? t('auth.invalid') : err.status === 429 ? t('auth.tooMany') : t(`auth.providerErrors.${err.code ?? ''}`, { defaultValue: t('auth.generic') })) : t('auth.generic'));
    } finally {
      setBusy(false);
    }
  }

  const Shell = (challenge || forgot ? 'div' : 'form') as 'form';
  return (
    <main className="hud-desktop grid h-full place-items-center p-4">
      <div className="absolute right-4 top-4 inline-flex overflow-hidden rounded-md border border-hud-border" role="group" aria-label={t('shell.language')}>
        {LOCALES.map((l) => (
          <button key={l} aria-pressed={i18n.language === l} onClick={() => void setLanguage(l)}
            className={`px-2.5 py-1 text-xs uppercase ${i18n.language === l ? 'bg-hud-accent text-hud-accent-contrast' : 'text-hud-muted hover:bg-hud-accent/15'}`}>{l}</button>
        ))}
      </div>
      <Shell {...(challenge || forgot ? {} : { onSubmit: submit })} className="hud-glass-strong hud-corners animate-hud-in w-full max-w-sm rounded-xl border border-hud-border p-7 shadow-hud-glow" aria-labelledby="login-title">
        <div className="mb-6 text-center">
          <img src="/logo-ologicos.svg" alt="" aria-hidden="true" className="mx-auto mb-3 h-12 w-auto" />
          <h1 className="text-lg font-semibold tracking-[0.3em] text-hud-primary">{t('app.name')}</h1>
          <p className="mt-0.5 text-[11px] uppercase tracking-widest text-hud-muted">{t('app.byline')}</p>
          <p className="mt-1 text-xs text-hud-muted">{t('auth.subtitle')}</p>
        </div>
        <h2 id="login-title" className="sr-only">{t('auth.title')}</h2>
        {challenge ? (
          <TwoFactorPrompt challengeToken={challenge.token} trustedDays={challenge.days} methods={challenge.methods} onBack={() => setChallenge(null)}
            onExpired={() => { setChallenge(null); setError(t('auth.twoFactor.expired')); }} />
        ) : forgot ? (
          <ForgotPasswordForm initialEmail={email} onBack={() => setForgot(false)} />
        ) : (<>
        {ldap.length > 0 && !service && (
          <label className="mb-3 flex flex-col gap-1"><span className="hud-label">{t('auth.source')}</span>
            <select data-testid="login-source" className={inputClass} value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="local">{t('auth.localAccount')}</option>{ldap.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
        )}
        <label className="mb-3 flex flex-col gap-1"><span className="hud-label">{external ? t('auth.username') : t('auth.email')}</span>
          <input className={inputClass} type={external ? 'text' : 'email'} autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
        <label className="mb-4 flex flex-col gap-1"><span className="hud-label">{t('auth.password')}</span>
          <input className={inputClass} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <p role="alert" className="mb-3 text-sm text-hud-danger">{error}</p>}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>{busy ? t('auth.submitting') : t('auth.submit')}</Button>
        {canReset && !external && !service && <button type="button" className="mt-3 w-full text-center text-xs text-hud-primary underline" onClick={() => { setError(null); setPassword(''); setForgot(true); }}>{t('auth.reset.link')}</button>}
        {oidc.length > 0 && !service && (
          <div className="mt-4 flex flex-col gap-2 border-t border-hud-border pt-4" data-testid="login-oidc">
            {oidc.map((p) => <a key={p.id} onClick={rememberAuthorize} href={`/api/auth/oidc/${encodeURIComponent(p.id)}/start`} className="block w-full rounded-md border border-hud-border px-3 py-2 text-center text-sm text-hud-primary hover:bg-hud-accent/15">{t('auth.loginWith', { name: p.name })}</a>)}
          </div>
        )}
        {sso && <button type="button" className="mt-3 w-full text-center text-xs text-hud-primary underline" onClick={() => { setService(!service); setError(null); }}>{service ? t('auth.serviceAccount.back') : t('auth.serviceAccount.use')}</button>}
        {sso && service && <p className="mt-2 text-xs text-hud-muted">{t('auth.serviceAccount.hint')}</p>}
        </>)}
      </Shell>
    </main>
  );
}
