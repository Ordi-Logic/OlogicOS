import { apiFetch, useAuth } from './auth/session';

/**
 * Signale au serveur une erreur inattendue de l'interface (visible des administrateurs dans « Événements »).
 * Le message n'est jamais envoyé ; plafond par session, et un échec d'envoi est ignoré (pas de boucle).
 */
const MAX_PER_SESSION = 10;
const sent = new Set<string>();
// Réseau, abandon et refus de l'API : attendus, déjà montrés à l'utilisateur ou tracés par le serveur.
const EXPECTED = new Set(['ApiError', 'AbortError']);

export function reportClientError(error: unknown, kind: 'render' | 'error' | 'rejection', moduleId?: string): void {
  if (!(error instanceof Error) || EXPECTED.has(error.name) || !useAuth.getState().user) return;
  const report = { name: error.name.slice(0, 80), stack: (error.stack ?? '').slice(0, 8000), kind, ...(moduleId ? { moduleId } : {}) };
  const key = `${report.name}|${report.moduleId}|${report.stack}`;
  if (sent.size >= MAX_PER_SESSION || sent.has(key)) return;
  sent.add(key);
  apiFetch('/api/client-errors', { method: 'POST', json: report }).catch(() => {});
}

/** Erreurs hors rendu React (gestionnaires d'événements, promesses). */
export function watchGlobalErrors(target: Window = window): void {
  target.addEventListener('error', (e) => reportClientError(e.error, 'error'));
  target.addEventListener('unhandledrejection', (e) => reportClientError(e.reason, 'rejection'));
}

export const resetErrorReports = (): void => sent.clear();
