import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from './session';

/** Page `/sso?moduleId&instanceId&state` : un site (module « serveur ») renvoie ici ses visiteurs ; connecté, on obtient un ticket à usage unique et on retourne au site. */
export function ssoParams(search: string): { moduleId: string; instanceId: string; state: string } | null {
  const p = new URLSearchParams(search);
  const moduleId = p.get('moduleId') ?? ''; const instanceId = p.get('instanceId') ?? ''; const state = p.get('state') ?? '';
  return /^[a-z][a-z0-9-]{1,31}$/.test(moduleId) && instanceId && instanceId.length <= 64 && state.length >= 16 && state.length <= 1500 ? { moduleId, instanceId, state } : null;
}

export function SsoPage() {
  const { t } = useTranslation();
  const [error, setError] = useState<'invalid' | 'failed' | null>(null);
  useEffect(() => {
    const params = ssoParams(window.location.search);
    if (!params) { setError('invalid'); return; }
    let cancelled = false;
    apiFetch<{ redirect: string }>(`/api/sso/ticket?${new URLSearchParams(params)}`)
      .then((r) => { if (!cancelled && /^https?:\/\//i.test(r.redirect)) window.location.replace(r.redirect); else if (!cancelled) setError('failed'); })
      .catch(() => { if (!cancelled) setError('failed'); });
    return () => { cancelled = true; };
  }, []);
  return (
    <div className="hud-desktop grid h-full place-items-center p-4">
      <div className="max-w-md rounded-md border border-hud-border bg-hud-surface p-6 text-center" role="status">
        <h1 className="hud-label mb-3">{t('sso.title')}</h1>
        {!error && <p className="text-sm text-hud-muted">{t('sso.connecting')}</p>}
        {error && <><p className="mb-3 text-sm text-hud-danger" role="alert">{t(error === 'invalid' ? 'sso.invalid' : 'sso.failed')}</p><a className="text-sm text-hud-primary underline" href="/">{t('sso.retry')}</a></>}
      </div>
    </div>
  );
}
