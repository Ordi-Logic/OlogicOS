// Fonctions communes (popup, options, service d'arrière-plan). Aucune dépendance.
export const ext = globalThis.browser ?? globalThis.chrome;
export const t = (key, sub) => ext.i18n.getMessage(key, sub) || key;

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** Origine du serveur OlogicOS saisie par l'utilisateur : HTTPS, ou HTTP sur la machine elle-même. Sinon null. */
export function serverOrigin(input) {
  const text = String(input ?? '').trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (u.username || u.password || !u.hostname) return null;
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL_HOSTS.includes(u.hostname)) ? u.origin : null;
  } catch { return null; }
}

/** Motif d'autorisation d'hôte (sans port : Firefox les refuse). */
export const hostPattern = (origin) => { const u = new URL(origin); return `${u.protocol}//${u.hostname}/*`; };

/** Origine d'une page remplissable, sinon null (pages internes du navigateur, fichiers…). */
export function pageOrigin(url) {
  try { const u = new URL(url); return ['http:', 'https:'].includes(u.protocol) ? u.origin : null; } catch { return null; }
}

export class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

export async function request(server, path, { method = 'GET', body, token, unlockKey } = {}) {
  let res;
  try {
    // Aucun cookie ; aucune redirection suivie : le jeton ne part qu'à l'adresse appairée.
    res = await fetch(`${server}/api/extension/v1/${path}`, {
      method, credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...(unlockKey ? { 'x-ologicos-unlock': unlockKey } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch { throw new ApiError(0, 'NETWORK'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'ERROR');
  return data;
}

/** Verrouille : oublie la clé et tout ce qui est gardé en mémoire, puis le dit au serveur. */
export async function lock() {
  await ext.storage.session.remove(['unlockKey', 'pending', 'lastFill']);
  await ext.action.setBadgeText({ text: '' });
  const { server, token } = await ext.storage.local.get(['server', 'token']);
  if (server && token) await request(server, 'lock', { method: 'POST', token }).catch(() => {});
}

export const errorText = (e) => {
  const key = `error_${e?.code}`;
  return ext.i18n.getMessage(key) || t('error_generic');
};

/** Libellés des éléments `data-i18n` / `data-i18n-placeholder`. */
export function translate(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) { el.placeholder = t(el.dataset.i18nPlaceholder); el.setAttribute('aria-label', el.placeholder); }
}
