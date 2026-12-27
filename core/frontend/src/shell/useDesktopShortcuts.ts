import { useEffect } from 'react';
import { useDesktop } from '../store/desktop';
import { useKiosk } from '../store/kiosk';
import { useSearchPalette } from './search/store';
import { lockSession, useAuth } from '../auth/session';

/** Lit la combinaison : `Ctrl+Alt+←/→` (cyclique) ou `Ctrl+Alt+1..8`. Basé sur `code` : indépendant de la disposition AZERTY/QWERTY. */
export function shortcutTarget(e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'code'>): { delta: number } | { index: number } | null {
  if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return null;
  if (e.code === 'ArrowLeft') return { delta: -1 };
  if (e.code === 'ArrowRight') return { delta: 1 };
  const m = /^(?:Digit|Numpad)([1-8])$/.exec(e.code);
  return m ? { index: Number(m[1]) - 1 } : null;
}

/** `Ctrl+Alt+L` : verrouiller la session. */
export const isLockShortcut = (e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'code'>) => e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && e.code === 'KeyL';

/** `Ctrl+K` / `Cmd+K` : recherche globale. */
export const isSearchShortcut = (e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'key'>) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
/** Zones où Ctrl+K appartient à l'application : terminal et éditeurs de code. */
const OWN_KEYS = '.xterm, .cm-editor, .monaco-editor';

/** Raccourcis de navigation entre bureaux. Désactivés dans un terminal (xterm capture les touches). */
export function useDesktopShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Verrouillage : actif aussi dans un terminal ; sans effet si la session est déjà verrouillée.
      if (isLockShortcut(e) && !useAuth.getState().lock) {
        e.preventDefault();
        void lockSession('screen').catch((err) => console.warn('[lock] verrouillage impossible', err));
        return;
      }
      if (isSearchShortcut(e)) {
        // `defaultPrevented` : une application au premier plan a déjà pris ce raccourci pour sa propre recherche.
        if (e.defaultPrevented || useAuth.getState().lock || useKiosk.getState().active) return;
        if (e.target instanceof Element && e.target.closest(OWN_KEYS)) return;
        e.preventDefault();
        const { open, setOpen } = useSearchPalette.getState();
        setOpen(!open);
        return;
      }
      const target = shortcutTarget(e);
      if (!target) return;
      if (e.target instanceof Element && e.target.closest('.xterm')) return;
      const { desktops, switchTo } = useDesktop.getState();
      if (desktops.length < 2) return;
      e.preventDefault();
      switchTo(target);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
