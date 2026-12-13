import type { CustomTheme, ThemeId } from '../types';

const STORAGE_KEY = 'ologicos.theme';
export const HEX = /^#[0-9a-fA-F]{6}$/;

/** Texte lisible sur l'accent : noir ou blanc selon la luminance relative (WCAG). */
export function contrastOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return lum > 0.4 ? '#031018' : '#ffffff';
}

export interface ThemeState { theme: ThemeId; customTheme: CustomTheme | null }

export function resolveBase(s: ThemeState): 'dark' | 'light' {
  if (s.theme === 'ologicos-light') return 'light';
  if (s.theme === 'custom') return s.customTheme?.base ?? 'dark';
  return 'dark';
}

/** Applique le thème sur <html> (attributs + variable d'accent) et le mémorise pour le prochain chargement. */
export function applyTheme(s: ThemeState, root: HTMLElement = document.documentElement): void {
  const base = resolveBase(s);
  root.dataset.theme = s.theme;
  root.dataset.base = base;
  let accent: string | undefined;
  if (s.theme === 'custom' && s.customTheme && HEX.test(s.customTheme.accent)) accent = s.customTheme.accent;
  if (accent) {
    root.style.setProperty('--custom-accent', accent);
    root.style.setProperty('--custom-contrast', contrastOn(accent));
  } else {
    root.style.removeProperty('--custom-accent');
    root.style.removeProperty('--custom-contrast');
  }
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: s.theme, base, accent })); } catch { /* stockage indisponible */ }
}
