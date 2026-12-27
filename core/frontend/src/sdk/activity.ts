import { createContext, useContext, useSyncExternalStore } from 'react';

/** `false` quand la fenêtre hôte est réduite ou sur un autre bureau. Hors fenêtre (widgets, Pocket) : actif. */
export const WindowActivityContext = createContext(true);

const subscribe = (fn: () => void) => {
  document.addEventListener('visibilitychange', fn);
  return () => document.removeEventListener('visibilitychange', fn);
};

/** Vrai si l'utilisateur peut voir le contenu : fenêtre affichée ET onglet visible. */
export function useIsActive(): boolean {
  const visible = useSyncExternalStore(subscribe, () => !document.hidden, () => true);
  return useContext(WindowActivityContext) && visible;
}
