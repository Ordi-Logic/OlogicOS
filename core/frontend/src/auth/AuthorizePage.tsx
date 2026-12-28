import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, apiFetch } from './session';

const RETURN_KEY = 'ologicos_return';
const ID_RE = /^[A-Za-z0-9_-]{20,64}$/;

/** Identifiant de la demande SSO portée par `/authorize?request=…`. */
export function authorizeRequest(search: string): string | null {
  const id = new URLSearchParams(search).get('request') ?? '';
  return ID_RE.test(id) ? id : null;
}

/** Avant un aller-retour vers un fournisseur externe (qui revient sur `/`) : retenir la demande en cours. */
export function rememberAuthorize(): void {
  const id = window.location.pathname === '/authorize' ? authorizeRequest(window.location.search) : null;
  try { if (id) sessionStorage.setItem(RETURN_KEY, id); else sessionStorage.removeItem(RETURN_KEY); } catch { /* stockage indisponible */ }
}

/** Demande à reprendre après le retour d'un fournisseur externe (lue une seule fois). */
export function takeAuthorize(): string | null {
  try {
    const id = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return id && ID_RE.test(id) ? `/authorize?request=${id}` : null;
  } catch { return null; }
}

type Failure = { kind: 'invalid' | 'expired' | 'failed' } | { kind: 'denied'; application: string };

// Une demande ne sert qu'une fois : un seul appel par identifiant, même si l'effet est rejoué (StrictMode).
const pending = new Map<string, Promise<{ redirect: string }>>();
const validate = (request: string) => {
  const call = pending.get(request) ?? apiFetch<{ redirect: string }>('/api/idp/authorize', { method: 'POST', json: { request } });
  pending.set(request, call);
  return call;
};

/** Page `/authorize?request=…` : une application tierce demande à OlogicOS d'identifier l'utilisateur connecté. */
export function AuthorizePage() {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<Failure | null>(null);
  useEffect(() => {
    const request = authorizeRequest(window.location.search);
    if (!request) { setFailure({ kind: 'invalid' }); return; }
    let cancelled = false;
    validate(request)
      .then((r) => { if (cancelled) return; if (/^https?:\/\//i.test(r.redirect)) window.location.replace(r.redirect); else setFailure({ kind: 'failed' }); })
      .catch((e: unknown) => {
        if (cancelled) return;
        const message = e instanceof ApiError ? e.message : '';
        if (message === 'access_denied') setFailure({ kind: 'denied', application: String((e as ApiError).body.application ?? '') });
        else setFailure({ kind: message === 'request_expired' ? 'expired' : 'failed' });
      });
    return () => { cancelled = true; };
  }, []);
  return (
    <div className="hud-desktop grid h-full place-items-center p-4">
      <div className="max-w-md rounded-md border border-hud-border bg-hud-surface p-6 text-center" role="status">
        <h1 className="hud-label mb-3">{t('authorize.title')}</h1>
        {!failure && <p className="text-sm text-hud-muted">{t('authorize.connecting')}</p>}
        {failure && (
          <>
            <p className="mb-3 text-sm text-hud-danger" role="alert">{failure.kind === 'denied' ? t('authorize.denied', { application: failure.application }) : t(`authorize.${failure.kind}`)}</p>
            <a className="text-sm text-hud-primary underline" href="/">{t('authorize.back')}</a>
          </>
        )}
      </div>
    </div>
  );
}
