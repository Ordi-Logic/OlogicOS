import { savePreferences } from '../auth/session';
import { setLanguage } from '../i18n';
import i18n from '../i18n';
import { applyTheme } from '../themes/apply';
import { useNotifications } from '../store/notifications';
import type { CustomTheme, Locale, ThemeId, User } from '../types';

function reportSaveError(err: unknown) {
  console.warn('[prefs]', err);
  useNotifications.getState().push({
    id: `prefs-${Date.now()}`, ts: new Date().toISOString(), type: 'ui.prefs.error', severity: 'warning',
    moduleId: null, instanceId: null, payload: { message: i18n.t('prefs.saveError') },
  });
}

/** Au login : le profil serveur fait foi pour la langue et le thème. */
export async function applyUserPreferences(user: Pick<User, 'locale' | 'theme' | 'customTheme'>): Promise<void> {
  if (i18n.language !== user.locale) await setLanguage(user.locale);
  applyTheme({ theme: user.theme, customTheme: user.customTheme });
}

/** Changement immédiat côté client, enregistrement en tâche de fond. */
export async function changeLocale(locale: Locale): Promise<void> {
  await setLanguage(locale);
  try { await savePreferences({ locale }); } catch (e) { reportSaveError(e); }
}

export async function changeTheme(theme: ThemeId, customTheme: CustomTheme | null): Promise<void> {
  applyTheme({ theme, customTheme });
  try { await savePreferences(theme === 'custom' && customTheme ? { theme, customTheme } : { theme }); } catch (e) { reportSaveError(e); }
}
