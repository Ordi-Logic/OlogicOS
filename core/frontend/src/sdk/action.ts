import { useCallback, useRef, useState } from 'react';
import { ApiError } from '../auth/session';
import i18n from '../i18n';
import { useNotifications } from '../store/notifications';

export interface RunOptions {
  /**
   * À réserver aux modifications : `true` (message générique) ou un texte déjà traduit, affiché en notification.
   * Un échec est alors notifié aussi, et un second appel pendant l'exécution est ignoré.
   */
  success?: boolean | string;
}

const defaultCodeOf = (e: unknown) => (e instanceof ApiError ? e.message : 'error');

/**
 * Exécute une action serveur ; expose l'état occupé et le code d'erreur (jamais de message brut).
 * `run` rend `undefined` en cas d'échec ou d'appel ignoré.
 */
export function useAction({ codeOf = defaultCodeOf }: { codeOf?: (e: unknown) => string } = {}) {
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]);
  const mutating = useRef(false);
  const latestCodeOf = useRef(codeOf);
  latestCodeOf.current = codeOf;

  const reset = useCallback(() => { setError(null); setDetails([]); }, []);
  const run = useCallback(async <T,>(fn: () => Promise<T>, { success }: RunOptions = {}): Promise<T | undefined> => {
    if (success && mutating.current) return undefined;
    if (success) mutating.current = true;
    setPending((n) => n + 1);
    reset();
    const { notify } = useNotifications.getState();
    try {
      const result = await fn();
      if (success) notify('success', success === true ? i18n.t('common.actionDone') : success);
      return result;
    } catch (e) {
      const code = latestCodeOf.current(e);
      setError(code);
      setDetails(e instanceof ApiError ? e.details : []);
      if (success) notify('error', i18n.t('common.actionFailed', { code }));
      return undefined;
    } finally {
      if (success) mutating.current = false;
      setPending((n) => n - 1);
    }
  }, [reset]);

  return { run, busy: pending > 0, error, details, reset, clear: reset };
}
