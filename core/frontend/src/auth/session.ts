import { create } from 'zustand';
import type { User } from '../types';
import i18n from '../i18n';
import { isSwitching, noteSwitching } from './masterNode';

/** Erreur API normalisée (statut HTTP + détails de validation du serveur). */
export class ApiError extends Error {
  constructor(public status: number, message: string, public details: string[] = [], public body: Record<string, unknown> = {}, public code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export type LockMode = 'kiosk' | 'screen';

interface AuthState {
  user: User | null;
  status: 'loading' | 'anon' | 'authed';
  /** Verrou de la session, imposé par le serveur : `kiosk` (affichage seul) ou `screen`. */
  lock: LockMode | null;
  /** Kiosque : la saisie du mot de passe est demandée. */
  askUnlock: boolean;
  setUser: (u: User) => void;
}

export const useAuth = create<AuthState>((set) => ({
  user: null,
  status: 'loading',
  lock: null,
  askUnlock: false,
  setUser: (user) => set({ user }),
}));

// Le jeton d'accès vit UNIQUEMENT en mémoire (jamais localStorage) : le refresh passe par un cookie httpOnly.
let accessToken: string | null = null;
let refreshing: Promise<User | null> | null = null;
const listeners = new Set<(token: string | null) => void>();

export const getAccessToken = () => accessToken;
export const onTokenChange = (fn: (t: string | null) => void) => (listeners.add(fn), () => listeners.delete(fn));

/** Verrou demandé mais pas encore confirmé par le serveur : un renouvellement de jeton ne doit pas le lever. */
let unconfirmed: LockMode | null = null;

function setSession(token: string | null, user: User | null, lock: LockMode | null = null) {
  accessToken = token;
  if (!user) unconfirmed = null;
  const kept = user ? (lock ?? unconfirmed) : null;
  useAuth.setState({ user, status: user ? 'authed' : 'anon', lock: kept, ...(kept ? {} : { askUnlock: false }) });
  listeners.forEach((fn) => fn(token));
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

function toError(res: Response, body: unknown): ApiError {
  const b = (body && typeof body === 'object' ? body : {}) as { message?: string; error?: string; details?: unknown };
  const details = Array.isArray(b.details) ? b.details.map(String) : [];
  const code = typeof b.error === 'string' ? b.error : undefined;
  if (code === 'MASTER_SWITCHING') { noteSwitching(); return new ApiError(res.status, i18n.t('masters.banner.switching'), details, b as Record<string, unknown>, code); }
  // Erreurs de licence (quota, fonctionnalité réservée) : message traduit et explicite, partout dans l'interface.
  if (res.status === 402 && (code === 'LICENSE_FEATURE_REQUIRED' || code === 'LICENSE_INSTANCE_LIMIT_REACHED')) {
    const x = b as Record<string, unknown>;
    const edition = i18n.t(`system.license.editions.${String(x.edition ?? 'community')}`);
    const feature = i18n.t(`system.license.features.${String(x.feature ?? '')}`, { defaultValue: String(x.feature ?? '') });
    return new ApiError(res.status, i18n.t(`system.license.errors.${code}`, { edition, feature, current: String(x.current ?? ''), limit: String(x.limit ?? '') }), details, x, code);
  }
  if (code && /^(VAULT_|CREDENTIAL_)/.test(code)) {
    return new ApiError(res.status, i18n.t(`vault.errors.${code}`, { defaultValue: code, ...(b as Record<string, unknown>) }), details, b as Record<string, unknown>, code);
  }
  return new ApiError(res.status, b.message ?? b.error ?? res.statusText, details, b as Record<string, unknown>, code);
}

/** Renouvellement unique même si plusieurs requêtes reçoivent un 401 en même temps. */
export function refreshSession(): Promise<User | null> {
  refreshing ??= (async () => {
    try {
      const ask = () => fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
      let res = await ask();
      // Bascule entre maîtres : la session reste valable, on attend le nouveau maître actif au lieu de déconnecter.
      for (let i = 0; i < 60 && res.status === 503 && isSwitching(503, await parse(res.clone())); i++) { noteSwitching(); await new Promise((r) => setTimeout(r, 2000)); res = await ask(); }
      if (!res.ok) { setSession(null, null); return null; }
      const body = (await res.json()) as { accessToken: string; user: User; lock?: LockMode | null };
      setSession(body.accessToken, body.user, body.lock ?? null);
      return body.user;
    } catch {
      setSession(null, null);
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Adopte une session déjà émise par le serveur (assistant de premier démarrage) sans passer par /api/auth/login. */
export function adoptSession(token: string, user: User): void { setSession(token, user); }

export async function bootstrap(): Promise<void> {
  await refreshSession();
}

/** Résultat de l'étape 1 : session ouverte, ou second facteur requis (jeton de défi à durée courte). */
export interface SecondFactorMethods { totp: boolean; duo: boolean }
export type LoginResult = { requires2FA: false } | { requires2FA: true; challengeToken: string; trustedDeviceDays: number; methods: SecondFactorMethods };

export async function login(email: string, password: string, providerId?: string): Promise<LoginResult> {
  const res = await fetch('/api/auth/login', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, ...(providerId ? { providerId } : {}) }),
  });
  const body = await parse(res);
  if (!res.ok) throw toError(res, body);
  const b = body as { requires2FA?: boolean; challengeToken?: string; trustedDeviceDays?: number; methods?: SecondFactorMethods; accessToken?: string; user?: User };
  if (b.requires2FA && b.challengeToken) return { requires2FA: true, challengeToken: b.challengeToken, trustedDeviceDays: b.trustedDeviceDays ?? 0, methods: b.methods ?? { totp: true, duo: false } };
  setSession(b.accessToken!, b.user!);
  return { requires2FA: false };
}

/** Fournisseurs d'identité actifs proposés sur l'écran de connexion (vide si aucun ou hors licence). */
export interface LoginProvider { id: string; type: 'ldap' | 'oidc'; name: string }
export async function fetchLoginProviders(): Promise<LoginProvider[]> {
  try {
    const res = await fetch('/api/auth/providers', { credentials: 'same-origin' });
    return res.ok ? ((await res.json()) as LoginProvider[]) : [];
  } catch { return []; }
}

/** Récupération de mot de passe. `fetchPasswordResetByEmail` : le serveur sait-il envoyer un lien ? */
export async function fetchPasswordResetByEmail(): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/password/options', { credentials: 'same-origin' });
    return res.ok && ((await res.json()) as { email?: boolean }).email === true;
  } catch { return false; }
}
async function passwordPost<T>(path: string, body: Record<string, string>): Promise<T> {
  const res = await fetch(`/api/auth/password/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await parse(res);
  if (!res.ok) throw toError(res, out);
  return out as T;
}
export const forgotPassword = (email: string) => passwordPost<{ ok: true }>('forgot', { email });
export const checkResetToken = (token: string) => passwordPost<{ ok: true }>('reset/check', { token });
export const resetPassword = (token: string, newPassword: string) => passwordPost<{ ok: true }>('reset', { token, newPassword });

/** Compte de service via le portail SSO d'un site : pas de session de console, le serveur renvoie directement l'URL de retour (ticket inclus). */
export async function serviceSsoLogin(email: string, password: string, params: { moduleId: string; instanceId: string; state: string }): Promise<string> {
  const res = await fetch('/api/sso/service-login', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, ...params }),
  });
  const body = await parse(res);
  if (!res.ok) throw toError(res, body);
  return (body as { redirect: string }).redirect;
}

/** Étape 2 du login : code TOTP (6 chiffres) ou code de secours ; `trustDevice` mémorise ce poste (cookie httpOnly). */
export async function login2fa(challengeToken: string, code: string, trustDevice: boolean): Promise<void> {
  const res = await fetch('/api/auth/login/2fa', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ challengeToken, code, trustDevice }),
  });
  const body = await parse(res);
  if (!res.ok) throw toError(res, body);
  const { accessToken: token, user } = body as { accessToken: string; user: User };
  setSession(token, user);
}

/** Adopte une session ré-émise par le serveur (activation du 2FA : les anciens jetons sont révoqués). */
export function replaceSession(token: string, user: User): void { setSession(token, user); }

const logoutTasks: (() => Promise<unknown>)[] = [];
/** Nettoyage à faire tant que la session est encore valide (ex. désabonnement push de l'appareil). */
export const onBeforeLogout = (task: () => Promise<unknown>): void => { logoutTasks.push(task); };

export async function logout(): Promise<void> {
  // Borné : un service indisponible ne doit jamais retenir la déconnexion.
  if (logoutTasks.length) await Promise.race([Promise.allSettled(logoutTasks.map((t) => t())), new Promise((r) => setTimeout(r, 3000))]);
  try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch { /* hors ligne : on se déconnecte localement */ }
  setSession(null, null);
}

/** Site d'exécution choisi dans la modale d'une NOUVELLE instance : joint (en-tête) à sa création et à « Tester la connexion », y compris pour les formulaires propres aux modules. */
let runOnDraft: string | null = null;
const runOnListeners = new Set<() => void>();
export function setRunOnDraft(id: string | null): void { if (runOnDraft === id) return; runOnDraft = id; runOnListeners.forEach((l) => l()); }
/** Abonnement au site d'exécution en cours de choix (création) : pour les formulaires dépendant du site (`useRunOnDraft`). */
export const subscribeRunOnDraft = (l: () => void): (() => void) => { runOnListeners.add(l); return () => { runOnListeners.delete(l); }; };
export const getRunOnDraft = (): string | null => runOnDraft;
const RUN_ON_PATH = /^\/api\/(?:instances|modules\/[a-z][a-z0-9-]*\/test-connection)\/?(?:\?.*)?$/;

/** Identifiant de session porté par le jeton d'accès (lecture locale, sans valeur de contrôle). */
export function getSessionId(): string | null {
  try { return (JSON.parse(atob(accessToken!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sid?: string }).sid ?? null; } catch { return null; }
}

/** Verrouille la session. L'écran est masqué sans attendre la réponse du serveur. */
export async function lockSession(mode: LockMode): Promise<void> {
  if (mode === 'screen') { unconfirmed = mode; useAuth.setState({ lock: mode, askUnlock: false }); }
  const post = () => apiFetch('/api/auth/lock', { method: 'POST', json: { mode } });
  try { await post(); } catch (e) {
    // Jeton émis avant la mise à jour (sans identifiant de session) : on le renouvelle une fois.
    if (!(e instanceof ApiError) || e.status !== 409) throw e;
    await refreshSession();
    await post();
  }
  unconfirmed = null;
  useAuth.setState({ lock: mode });
}

export async function unlock(password: string, username?: string): Promise<void> {
  await apiFetch('/api/auth/unlock', { method: 'POST', json: { password, ...(username ? { username } : {}) } });
  unconfirmed = null;
  useAuth.setState({ lock: null, askUnlock: false });
}

/** Réponse 423 : le serveur signale que la session est verrouillée (autre onglet, ancien jeton). */
function noticeLock(e: ApiError): ApiError {
  const mode = e.body.mode;
  if (e.status === 423 && e.code === 'locked' && mode === 'screen') useAuth.setState({ lock: mode });
  return e;
}

/** fetch authentifié : Bearer, JSON, un seul renouvellement + nouvel essai sur 401. */
export async function apiFetch<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const run = async () => {
    const headers = new Headers(init.headers);
    if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);
    if (runOnDraft && init.method === 'POST' && RUN_ON_PATH.test(path)) headers.set('x-ologicos-run-on', runOnDraft);
    let body = init.body;
    if (init.json !== undefined) { body = JSON.stringify(init.json); headers.set('content-type', 'application/json'); }
    return fetch(path, { ...init, headers, body, credentials: 'same-origin' });
  };
  let res = await run();
  if (res.status === 401 && path !== '/api/auth/login') {
    const user = await refreshSession();
    if (!user) throw new ApiError(401, 'unauthorized');
    res = await run();
  }
  const payload = await parse(res);
  if (!res.ok) throw noticeLock(toError(res, payload));
  return payload as T;
}

/** Téléchargement authentifié d'un fichier binaire (PDF, HTML…) : même Bearer / renouvellement que apiFetch, résultat en Blob. */
export async function apiDownload(path: string, json?: unknown): Promise<{ blob: Blob; filename: string }> {
  const run = () => fetch(path, {
    ...(json === undefined ? {} : { method: 'POST', body: JSON.stringify(json) }),
    headers: { ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(json === undefined ? {} : { 'content-type': 'application/json' }) },
    credentials: 'same-origin',
  });
  let res = await run();
  if (res.status === 401) {
    const user = await refreshSession();
    if (!user) throw new ApiError(401, 'unauthorized');
    res = await run();
  }
  if (!res.ok) throw noticeLock(toError(res, await parse(res)));
  const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '');
  return { blob: await res.blob(), filename: m?.[1] ?? 'download' };
}

/**
 * Téléversement authentifié d'un corps binaire (`application/octet-stream`) avec progression.
 * XMLHttpRequest : `fetch` ne rapporte pas la progression d'envoi. Même renouvellement unique sur 401 que apiFetch.
 */
export async function apiUpload<T = unknown>(path: string, file: Blob, opts: { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal } = {}): Promise<T> {
  const run = () => new Promise<{ status: number; statusText: string; text: string }>((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    if (accessToken) xhr.setRequestHeader('authorization', `Bearer ${accessToken}`);
    xhr.upload.onprogress = (e) => opts.onProgress?.(e.loaded, e.total);
    const abort = () => xhr.abort();
    opts.signal?.addEventListener('abort', abort, { once: true });
    xhr.onloadend = () => opts.signal?.removeEventListener('abort', abort);
    xhr.onload = () => resolve({ status: xhr.status, statusText: xhr.statusText, text: xhr.responseText });
    xhr.onerror = () => reject(new ApiError(0, 'network'));
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    xhr.send(file);
  });
  let res = await run();
  if (res.status === 401) {
    if (!(await refreshSession())) throw new ApiError(401, 'unauthorized');
    res = await run();
  }
  let payload: unknown = res.text || null;
  try { payload = res.text ? JSON.parse(res.text) : null; } catch { /* corps non JSON */ }
  if (res.status < 200 || res.status >= 300) throw noticeLock(toError({ status: res.status, statusText: res.statusText } as Response, payload));
  return payload as T;
}

/** Enregistre les préférences (langue, thème, disposition) sur le profil. */
export async function savePreferences(patch: Partial<Pick<User, 'locale' | 'theme' | 'customTheme' | 'desktopLayout' | 'launcherFavorites' | 'autoLock'>>): Promise<void> {
  const user = await apiFetch<User>('/api/auth/me', { method: 'PATCH', json: patch });
  useAuth.getState().setUser(user);
}

/** Duo Push (étape 2) : lance la notification sur le téléphone de l'utilisateur. */
export async function duoPush(challengeToken: string): Promise<void> {
  const res = await fetch('/api/auth/login/2fa/duo', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ challengeToken }),
  });
  const body = await parse(res);
  if (!res.ok) throw toError(res, body);
}

/** Interroge le résultat du push : `pending` | `deny`, ou ouvre la session (`allow`). */
export async function duoStatus(challengeToken: string, trustDevice: boolean): Promise<'pending' | 'deny' | 'allow'> {
  const res = await fetch(`/api/auth/login/2fa/duo/status?challengeToken=${encodeURIComponent(challengeToken)}&trust=${trustDevice ? '1' : '0'}`, { credentials: 'same-origin' });
  const body = await parse(res);
  if (!res.ok) throw toError(res, body);
  const b = body as { status: 'pending' | 'deny' | 'allow'; accessToken?: string; user?: User };
  if (b.status === 'allow') setSession(b.accessToken!, b.user!);
  return b.status;
}
