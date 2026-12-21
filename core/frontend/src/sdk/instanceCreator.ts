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

export interface PendingEditor { moduleId: string; instanceId: string; nonce: number }
export const useInstanceEditor = create<{ pending: PendingEditor | null }>(() => ({ pending: null }));

/** Consomme (une seule fois) la demande d'édition en attente pour ce module. */
export function takePendingEditor(moduleId: string): PendingEditor | null {
  const cur = useInstanceEditor.getState().pending;
  if (!cur || cur.moduleId !== moduleId) return null;
  useInstanceEditor.setState({ pending: null });
  return cur;
}

/** Ouvre la fenêtre de configuration du module directement sur la modale d'édition d'une instance existante (admin ; le serveur reste juge). */
export function useOpenInstanceEditor() {
  const open = useWindows((s) => s.open);
  return (moduleId: string, instanceId: string) => {
    useInstanceEditor.setState({ pending: { moduleId, instanceId, nonce: ++nonce } });
    open({ appId: 'settings', moduleId });
  };
}

export interface PendingDeployer { moduleId: string; nonce: number }
export const useInstanceDeployer = create<{ pending: PendingDeployer | null }>(() => ({ pending: null }));

/** Consomme (une seule fois) la demande de déploiement en attente pour ce module. */
export function takePendingDeployer(moduleId: string): PendingDeployer | null {
  const cur = useInstanceDeployer.getState().pending;
  if (!cur || cur.moduleId !== moduleId) return null;
  useInstanceDeployer.setState({ pending: null });
  return cur;
}

/** Ouvre la fenêtre de configuration du module sur la modale « Déployer » (admin ; le serveur reste juge). */
export function useOpenInstanceDeployer() {
  const open = useWindows((s) => s.open);
  return (moduleId: string) => {
    useInstanceDeployer.setState({ pending: { moduleId, nonce: ++nonce } });
    open({ appId: 'settings', moduleId });
  };
}
