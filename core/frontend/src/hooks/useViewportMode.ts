import { useEffect, useState } from 'react';
import { create } from 'zustand';

/** Préférence utilisateur : `auto` suit la largeur de l'écran. */
export type ViewportPref = 'auto' | 'pocket' | 'desktop';
export type DeviceClass = 'mobile' | 'tablet' | 'desktop';
export type ViewportShell = 'pocket' | 'desktop';

export const VIEWPORT_PREFS: readonly ViewportPref[] = ['auto', 'pocket', 'desktop'];
export const MOBILE_MAX = 768; // < 768 px : mobile
export const TABLET_MAX = 1024; // 768–1023 px : tablette
export const PHONE_SHORT_SIDE_MAX = 500; // petit côté d'écran d'un téléphone tactile, quelle que soit son orientation
const STORAGE_KEY = 'ologicos.viewport';

export const deviceOf = (width: number): DeviceClass => (width < MOBILE_MAX ? 'mobile' : width < TABLET_MAX ? 'tablet' : 'desktop');

/** Shell à afficher : le mode forcé l'emporte ; en `auto`, le mobile (< 768 px) et le téléphone tenu en paysage passent en Pocket (la tablette garde le bureau). */
export function resolveViewportMode(width: number, pref: ViewportPref, phone = false): ViewportShell {
  if (pref === 'pocket') return 'pocket';
  if (pref === 'desktop') return 'desktop';
  return phone || deviceOf(width) === 'mobile' ? 'pocket' : 'desktop';
}

function readPref(): ViewportPref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'pocket' || v === 'desktop' ? v : 'auto';
  } catch { return 'auto'; }
}

interface PrefStore { preference: ViewportPref; setPreference: (p: ViewportPref) => void }
export const useViewportPref = create<PrefStore>((set) => ({
  preference: readPref(),
  setPreference: (preference) => {
    try { localStorage.setItem(STORAGE_KEY, preference); } catch { /* stockage indisponible */ }
    set({ preference });
  },
}));

const width = () => (typeof window === 'undefined' ? 1280 : window.innerWidth);

/** Largeur de fenêtre suivie via `resize` (couvre aussi la rotation de l'appareil). */
function useWindowWidth(): number {
  const [w, setW] = useState(width);
  useEffect(() => {
    const on = () => setW(width());
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    return () => { window.removeEventListener('resize', on); window.removeEventListener('orientationchange', on); };
  }, []);
  return w;
}

const isTouchDevice = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

/** Basé sur l'écran et non sur la fenêtre : l'ouverture du clavier virtuel ne fait pas changer de shell. */
const isPhoneScreen = () => isTouchDevice() && Math.min(window.screen.width, window.screen.height) < PHONE_SHORT_SIDE_MAX;

/** Détection responsive + préférence manuelle (Auto | Mobile / Pocket | Bureau Desktop). */
export function useViewportMode() {
  const preference = useViewportPref((s) => s.preference);
  const setPreference = useViewportPref((s) => s.setPreference);
  const w = useWindowWidth();
  return { preference, setPreference, width: w, device: deviceOf(w), mode: resolveViewportMode(w, preference, isPhoneScreen()), isTouch: isTouchDevice() };
}
