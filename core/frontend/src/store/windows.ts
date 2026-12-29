import { create } from 'zustand';
import { useDesktop } from './desktop';
import { confirmClose } from './closeGuards';

export type WindowType = 'workspace' | 'settings' | 'system';
export interface WinState {
  id: string; appId: string; moduleId?: string; instanceId?: string; windowType: WindowType; title?: string;
  /** Élément à montrer à l'ouverture (lien d'une notification). */
  ref?: string;
  x: number; y: number; w: number; h: number; z: number; minimized: boolean; maximized: boolean;
  /** Bureau virtuel de rattachement (null tant qu'aucun bureau n'est chargé). */
  desktopId: string | null;
  /** Épinglée : visible sur tous les bureaux. */
  sticky: boolean;
}
export interface OpenSpec { appId: string; moduleId?: string; instanceId?: string; w?: number; h?: number; windowType?: WindowType; title?: string; allowDuplicate?: boolean; ref?: string }

/** `appId` « workspace » = application du module, « settings » = configuration du module, le reste = application du cœur. */
export const windowTypeOf = (appId: string): WindowType => (appId === 'workspace' ? 'workspace' : appId === 'settings' ? 'settings' : 'system');

interface WindowsStore {
  windows: WinState[];
  z: number;
  open: (spec: OpenSpec) => string;
  close: (id: string) => void;
  focus: (id: string) => void;
  minimize: (id: string) => void;
  restore: (id: string) => void;
  /** Au premier plan ⇒ réduit ; réduite ⇒ restaurée ; en arrière-plan ⇒ focus. */
  toggleMinimize: (id: string) => void;
  /** Réduit toutes les fenêtres ; si tout est déjà réduit, les restaure. */
  toggleShowDesktop: () => void;
  toggleMaximize: (id: string) => void;
  /** Rattache la fenêtre à un autre bureau (sans effet sur une fenêtre épinglée sur tous les bureaux). */
  moveToDesktop: (id: string, desktopId: string) => void;
  toggleSticky: (id: string) => void;
  /** Les fenêtres d'un bureau supprimé passent sur le bureau qui prend sa place. */
  reassignDesktop: (from: string, to: string) => void;
  move: (id: string, x: number, y: number) => void;
  resize: (id: string, w: number, h: number, x: number, y: number) => void;
  reset: () => void;
}

/** Une seule fenêtre par (application, module) : rouvrir la ramène au premier plan. */
export const winKey = (w: { appId: string; moduleId?: string }) => `${w.appId}:${w.moduleId ?? ''}`;
/** Une fenêtre est affichée sur un bureau si elle y est rattachée ou si elle est épinglée sur tous les bureaux. */
export const isOnDesktop = (w: Pick<WinState, 'desktopId' | 'sticky'>, desktopId: string | null) => w.sticky || w.desktopId === desktopId;
const activeDesktop = () => useDesktop.getState().activeId;
/** Identifiant de la fenêtre visible au premier plan, s'il y en a une (sur le bureau `desktopId` si fourni). */
export function topWindowId(windows: WinState[], desktopId?: string | null): string | undefined {
  let top: WinState | undefined;
  for (const w of windows) {
    if (w.minimized || (desktopId !== undefined && !isOnDesktop(w, desktopId))) continue;
    if (!top || w.z > top.z) top = w;
  }
  return top?.id;
}
export const MIN_W = 320;
export const MIN_H = 200;

export const useWindows = create<WindowsStore>((set, get) => ({
  windows: [],
  z: 10,
  open(spec) {
    const { windows, z } = get();
    const desktopId = activeDesktop();
    const existing = spec.allowDuplicate ? undefined : windows.find((w) => winKey(w) === winKey(spec));
    if (existing) {
      // Rouvrir une fenêtre existante la ramène sur le bureau courant (sauf si elle est épinglée partout).
      set({
        z: z + 1,
        windows: windows.map((w) => (w.id === existing.id ? { ...w, minimized: false, z: z + 1, instanceId: spec.instanceId ?? w.instanceId, ref: spec.ref ?? w.ref, desktopId: w.sticky ? w.desktopId : desktopId } : w)),
      });
      return existing.id;
    }
    const n = windows.filter((w) => isOnDesktop(w, desktopId)).length % 8;
    const id = `${spec.appId}-${spec.moduleId ?? 'core'}-${z}`;
    set({
      z: z + 1,
      windows: [...windows, {
        id, appId: spec.appId, moduleId: spec.moduleId, instanceId: spec.instanceId, ref: spec.ref, windowType: spec.windowType ?? windowTypeOf(spec.appId), title: spec.title,
        x: 90 + n * 32, y: 70 + n * 28, w: spec.w ?? 760, h: spec.h ?? 480, z: z + 1, minimized: false, maximized: false, desktopId, sticky: false,
      }],
    });
    return id;
  },
  close(id) {
    const win = get().windows.find((w) => w.id === id);
    if (win?.appId === 'workspace' && win.moduleId && !confirmClose(win.moduleId)) return;
    set((s) => ({ windows: s.windows.filter((w) => w.id !== id) }));
  },
  focus(id) {
    const { windows, z } = get();
    const top = Math.max(0, ...windows.filter((w) => !w.minimized && isOnDesktop(w, activeDesktop())).map((w) => w.z));
    const cur = windows.find((w) => w.id === id);
    if (!cur || (cur.z === top && !cur.minimized)) return; // déjà au premier plan : évite un rendu inutile
    set({ z: z + 1, windows: windows.map((w) => (w.id === id ? { ...w, z: z + 1, minimized: false } : w)) });
  },
  minimize: (id) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, minimized: true } : w)) })),
  restore(id) {
    const { windows, z } = get();
    if (!windows.some((w) => w.id === id)) return;
    set({ z: z + 1, windows: windows.map((w) => (w.id === id ? { ...w, minimized: false, z: z + 1 } : w)) });
  },
  toggleMinimize(id) {
    const { windows } = get();
    const w = windows.find((x) => x.id === id);
    if (!w) return;
    if (w.minimized) get().restore(id);
    else if (topWindowId(windows, activeDesktop()) === id) get().minimize(id);
    else get().focus(id);
  },
  toggleShowDesktop() {
    const { windows } = get();
    const here = (w: WinState) => isOnDesktop(w, activeDesktop());
    const visible = windows.filter(here);
    const allHidden = visible.length > 0 && visible.every((w) => w.minimized);
    set({ windows: windows.map((w) => (here(w) ? { ...w, minimized: !allHidden } : w)) });
  },
  toggleMaximize: (id) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, maximized: !w.maximized } : w)) })),
  moveToDesktop: (id, desktopId) => set((s) => ({ windows: s.windows.map((w) => (w.id === id && !w.sticky ? { ...w, desktopId } : w)) })),
  toggleSticky: (id) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, sticky: !w.sticky, desktopId: w.sticky ? activeDesktop() : w.desktopId } : w)) })),
  reassignDesktop: (from, to) => set((s) => ({ windows: s.windows.map((w) => (w.desktopId === from ? { ...w, desktopId: to } : w)) })),
  move: (id, x, y) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, x, y } : w)) })),
  resize: (id, w, h, x, y) => set((s) => ({ windows: s.windows.map((win) => (win.id === id ? { ...win, w: Math.max(MIN_W, w), h: Math.max(MIN_H, h), x, y } : win)) })),
  reset: () => set({ windows: [], z: 10 }),
}));
