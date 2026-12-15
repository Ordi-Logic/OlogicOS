import { create } from 'zustand';
import { useWindows } from '../store/windows';

/** Valeurs initiales d'une création d'instance (jamais de secret : ils sont toujours saisis par l'utilisateur). */
export interface InstancePrefill { name?: string; config?: Record<string, unknown> }
export interface PendingCreator { moduleId: string; prefill: InstancePrefill; nonce: number }

let nonce = 0;
export const useInstanceCreator = create<{ pending: PendingCreator | null }>(() => ({ pending: null }));

/** Consomme (une seule fois) la demande de création en attente pour ce module. */
export function takePendingCreator(moduleId: string): PendingCreator | null {
  const cur = useInstanceCreator.getState().pending;
  if (!cur || cur.moduleId !== moduleId) return null;
  useInstanceCreator.setState({ pending: null });
  return cur;
}

/**
 * Ouvre la fenêtre de configuration d'un module sur la modale « Ajouter une instance », pré-remplie.
 * L'enregistrement reste soumis au serveur (rôle admin, validation du manifeste, quota de licence).
 */
export function useOpenInstanceCreator() {
  const open = useWindows((s) => s.open);
  return (moduleId: string, prefill: InstancePrefill = {}) => {
    useInstanceCreator.setState({ pending: { moduleId, prefill, nonce: ++nonce } });
    open({ appId: 'settings', moduleId });
  };
}
