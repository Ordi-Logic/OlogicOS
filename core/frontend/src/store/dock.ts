import { create } from 'zustand';

const KEY = 'ologicos.dock.collapsed';
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

/** Hauteur réservée en bas d'une fenêtre maximisée quand le dock est déployé. */
export const DOCK_RESERVED = '5.5rem';

interface DockStore { collapsed: boolean; toggle: () => void }

/** Préférence d'affichage du dock (simple booléen d'interface, sans donnée sensible). */
export const useDock = create<DockStore>((set, get) => ({
  collapsed: read(),
  toggle: () => {
    const collapsed = !get().collapsed;
    try { localStorage.setItem(KEY, collapsed ? '1' : '0'); } catch { /* stockage indisponible */ }
    set({ collapsed });
  },
}));
