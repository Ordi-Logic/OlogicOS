import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { useWindows } from '../store/windows';

/** Message remis à l'application (Workspace) d'un module lors de son ouverture depuis un widget. */
export interface WorkspaceHandoff { instanceId?: string; prompt?: string; nonce: number }

const useHandoffs = create<{ byModule: Record<string, WorkspaceHandoff | undefined> }>(() => ({ byModule: {} }));
let nonce = 0;

/** Ouvre (ou ramène au premier plan) le Workspace d'un module, éventuellement avec un prompt à traiter. */
export function useOpenWorkspace() {
  const open = useWindows((s) => s.open);
  return (moduleId: string, opts: { instanceId?: string; prompt?: string; w?: number; h?: number } = {}) => {
    if (opts.prompt !== undefined || opts.instanceId) {
      useHandoffs.setState((s) => ({ byModule: { ...s.byModule, [moduleId]: { instanceId: opts.instanceId, prompt: opts.prompt, nonce: ++nonce } } }));
    }
    open({ appId: 'workspace', moduleId, instanceId: opts.instanceId, w: opts.w, h: opts.h });
  };
}

/** Côté Workspace : reçoit (une seule fois) chaque message déposé par `useOpenWorkspace`. */
export function useWorkspaceHandoff(moduleId: string, handler: (h: WorkspaceHandoff) => void): void {
  const h = useRef(handler);
  h.current = handler;
  const cur = useHandoffs((s) => s.byModule[moduleId]);
  useEffect(() => {
    if (!cur) return;
    useHandoffs.setState((s) => ({ byModule: { ...s.byModule, [moduleId]: undefined } }));
    h.current(cur);
  }, [cur, moduleId]);
}
