import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import fr from './locales/fr.json';
import en from './locales/en.json';
import type { Locale } from '../types';

export const LOCALES: Locale[] = ['fr', 'en'];
const STORAGE_KEY = 'ologicos.lang';

export function detectLocale(): Locale {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
  if (saved === 'fr' || saved === 'en') return saved;
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('en') ? 'en' : 'fr';
}

export const moduleNs = (moduleId: string) => `mod:${moduleId}`;

void i18n.use(initReactI18next).init({
  resources: { fr: { core: fr }, en: { core: en } },
  lng: detectLocale(),
  fallbackLng: ['fr', 'en'],
  defaultNS: 'core',
  ns: ['core'],
  // « mod:<id> » est un nom d'espace de noms : le séparateur ':' ne doit pas être interprété.
  nsSeparator: false,
  interpolation: { escapeValue: false },
  returnNull: false,
});

/** Fusionne les traductions embarquées par un module sous l'espace `mod:<id>`. */
export function addModuleLocale(moduleId: string, lng: Locale, bundle: object): void {
  i18n.addResourceBundle(lng, moduleNs(moduleId), bundle, true, true);
}

/** Traduit une chaîne du manifeste d'un module (clé i18n du module, ou texte brut en repli). */
export function tm(moduleId: string, key: string | undefined, fallback?: string): string {
  if (!key) return fallback ?? '';
  return i18n.t(key, { ns: moduleNs(moduleId), defaultValue: fallback ?? key });
}

let loadLocale: (lng: Locale) => Promise<void> = async () => {};

/** Chargement à la demande des traductions des modules (branché par `main.tsx`, évite un import i18n → registre). */
export function setLocaleLoader(loader: (lng: Locale) => Promise<void>): void {
  loadLocale = loader;
}

export async function setLanguage(lng: Locale): Promise<void> {
  localStorage.setItem(STORAGE_KEY, lng);
  document.documentElement.lang = lng;
  // Avant le changement, pour ne jamais afficher de clé brute ; un échec (hors ligne) ne bloque pas la langue du cœur.
  await loadLocale(lng).catch((e) => console.warn('[i18n] traductions des modules indisponibles', e));
  await i18n.changeLanguage(lng);
}

export default i18n;
