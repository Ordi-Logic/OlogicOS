import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { useWindows } from '../store/windows';
import { setCloseGuard } from '../store/closeGuards';

/** Fichier d'un stockage `ctx.storage` : référence de la source + chemin relatif à sa racine. */
export interface FileRef { storage: string; path: string }
/** Message remis à l'application (Workspace) d'un module lors de son ouverture depuis un widget ou un autre module. */
export interface WorkspaceHandoff { instanceId?: string; prompt?: string; file?: FileRef; /** Module dont on veut déployer l'application (voir `useAppDeployer`). */ app?: string; nonce: number }

// File d'attente par module : deux ouvertures rapprochées (deux fichiers) ne s'écrasent pas.
const useHandoffs = create<{ byModule: Record<string, WorkspaceHandoff[] | undefined> }>(() => ({ byModule: {} }));
let nonce = 0;

/** Ouvre (ou ramène au premier plan) le Workspace d'un module, éventuellement avec un prompt ou un fichier à traiter. */
export function useOpenWorkspace() {
  const open = useWindows((s) => s.open);
  return (moduleId: string, opts: { instanceId?: string; prompt?: string; file?: FileRef; app?: string; w?: number; h?: number } = {}) => {
    const { instanceId, prompt, file, app } = opts;
    if (prompt !== undefined || instanceId || file || app) {
      useHandoffs.setState((s) => ({ byModule: { ...s.byModule, [moduleId]: [...(s.byModule[moduleId] ?? []), { instanceId, prompt, file, app, nonce: ++nonce }] } }));
    }
    open({ appId: 'workspace', moduleId, instanceId, w: opts.w, h: opts.h });
  };
}

/** Côté Workspace : reçoit (une seule fois, dans l'ordre) chaque message déposé par `useOpenWorkspace`. */
export function useWorkspaceHandoff(moduleId: string, handler: (h: WorkspaceHandoff) => void): void {
  const h = useRef(handler);
  h.current = handler;
  const queued = useHandoffs((s) => s.byModule[moduleId]);
  useEffect(() => {
    // Lu dans le store : un second passage de l'effet (StrictMode) ne rejoue pas une file déjà vidée.
    const pending = useHandoffs.getState().byModule[moduleId];
    if (!pending) return;
    useHandoffs.setState((s) => ({ byModule: { ...s.byModule, [moduleId]: undefined } }));
    pending.forEach((m) => h.current(m));
  }, [queued, moduleId]);
}

/**
 * Demande confirmation (`message`) avant de fermer la fenêtre du module ou de quitter la page. `null` = rien à protéger.
 */
export function useWorkspaceCloseGuard(moduleId: string, message: string | null): void {
  useEffect(() => {
    if (message === null) return;
    setCloseGuard(moduleId, message);
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', onUnload);
    return () => { setCloseGuard(moduleId, null); window.removeEventListener('beforeunload', onUnload); };
  }, [moduleId, message]);
}
