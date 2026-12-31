import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, logout, savePreferences, useAuth } from '../auth/session';
import { idleDelayMin } from '../auth/useIdleLock';
import { LOCALES } from '../i18n';
import { changeLocale, changeTheme } from '../shell/preferences';
import { HEX } from '../themes/apply';
import { Button, inputClass } from '../components/ui';
import { Icon } from '../components/Icon';
import type { ThemeId } from '../types';
import { DEFAULT_CUSTOM_ACCENT, PICKER_FALLBACK } from '../themes/defaults';

const THEMES: ThemeId[] = ['ologicos-dark', 'ologicos-light', 'custom'];
const IDLE_DELAYS = [1, 5, 10, 15, 30, 60, 120, 240];

export default function PreferencesApp() {
  const { t, i18n } = useTranslation();
  const user = useAuth((s) => s.user);
  const [accent, setAccent] = useState(user?.customTheme?.accent ?? DEFAULT_CUSTOM_ACCENT);
  const [base, setBase] = useState<'dark' | 'light'>(user?.customTheme?.base ?? 'dark');
  const [exportError, setExportError] = useState(false);
  if (!user) return null;

  async function exportConfig() {
    setExportError(false);
    try {
      const data = await apiFetch<{ exportedAt: string }>('/api/export');
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = `ologicos-config-${data.exportedAt.slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setExportError(true); }
  }
  const custom = HEX.test(accent) ? { base, accent } : null;
  const autoLock = user.autoLock ?? { delayMin: 0, action: 'lock' as const };
  const max = user.autoLockMaxMin ?? 0;
  const delay = idleDelayMin(autoLock.delayMin, max);
  const delays = [...new Set([...IDLE_DELAYS, delay, max])].filter((n) => n > 0 && (!max || n <= max)).sort((a, b) => a - b);

  return (
    <div className="flex flex-col gap-6 p-5">
      <section aria-labelledby="pref-lang">
        <h3 id="pref-lang" className="hud-label mb-2">{t('prefs.language')}</h3>
        <div role="group" aria-labelledby="pref-lang" className="inline-flex overflow-hidden rounded-md border border-hud-border">
          {LOCALES.map((l) => (
            <button key={l} aria-pressed={i18n.language === l} onClick={() => void changeLocale(l)}
              className={`px-4 py-1.5 text-sm uppercase ${i18n.language === l ? 'bg-hud-accent text-hud-accent-contrast' : 'hover:bg-hud-accent/15'}`}>{l}</button>
          ))}
        </div>
      </section>

      <section aria-labelledby="pref-theme">
        <h3 id="pref-theme" className="hud-label mb-2">{t('prefs.theme')}</h3>
        <div role="radiogroup" aria-labelledby="pref-theme" className="grid grid-cols-3 gap-3">
          {THEMES.map((id) => (
            <button key={id} role="radio" aria-checked={user.theme === id}
              onClick={() => void changeTheme(id, id === 'custom' ? custom : user.customTheme)}
              className={`rounded-lg border p-3 text-left text-sm transition ${user.theme === id ? 'border-hud-accent shadow-hud-glow' : 'border-hud-border hover:border-hud-accent/60'}`}>
              <span className="mb-2 block h-8 rounded" data-theme={id === 'custom' ? 'custom' : id} data-base={id === 'ologicos-light' ? 'light' : id === 'custom' ? base : 'dark'}
                style={{ background: 'linear-gradient(135deg, var(--hud-bg), var(--hud-accent))', ...(id === 'custom' ? ({ '--custom-accent': accent } as React.CSSProperties) : {}) }} />
              {t(`prefs.themes.${id}`)}
            </button>
          ))}
        </div>

        {user.theme === 'custom' && (
          <div className="mt-4 flex flex-wrap items-end gap-4">
            <label className="flex flex-col gap-1 text-sm">
              <span className="hud-label">{t('prefs.accent')}</span>
              <input type="color" value={HEX.test(accent) ? accent : PICKER_FALLBACK} className="h-9 w-16 cursor-pointer rounded border border-hud-border bg-transparent"
                onChange={(e) => { setAccent(e.target.value); void changeTheme('custom', { base, accent: e.target.value }); }} />
            </label>
            <fieldset className="flex flex-col gap-1">
              <legend className="hud-label mb-1">{t('prefs.base')}</legend>
              <div className="inline-flex overflow-hidden rounded-md border border-hud-border">
                {(['dark', 'light'] as const).map((b) => (
                  <button key={b} aria-pressed={base === b}
                    onClick={() => { setBase(b); void changeTheme('custom', { base: b, accent }); }}
                    className={`px-3 py-1.5 text-sm ${base === b ? 'bg-hud-accent text-hud-accent-contrast' : 'hover:bg-hud-accent/15'}`}>{b === 'dark' ? t('prefs.baseDark') : t('prefs.baseLight')}</button>
                ))}
              </div>
            </fieldset>
          </div>
        )}
      </section>

      <section aria-labelledby="pref-lock">
        <h3 id="pref-lock" className="hud-label mb-2">{t('prefs.autoLock')}</h3>
        <div className="flex flex-wrap gap-4">
          <label className="flex flex-col gap-1 text-sm">{t('prefs.autoLockDelay')}
            <select className={inputClass} value={delay} data-testid="pref-lock-delay" onChange={(e) => void savePreferences({ autoLock: { ...autoLock, delayMin: Number(e.target.value) } })}>
              {!max && <option value={0}>{t('prefs.autoLockNever')}</option>}
              {delays.map((n) => <option key={n} value={n}>{t('prefs.autoLockMinutes', { count: n })}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">{t('prefs.autoLockAction')}
            <select className={inputClass} value={autoLock.action} disabled={!delay} data-testid="pref-lock-action" onChange={(e) => void savePreferences({ autoLock: { delayMin: autoLock.delayMin, action: e.target.value as 'lock' | 'kiosk' } })}>
              <option value="lock">{t('prefs.autoLockScreen')}</option>
              <option value="kiosk">{t('prefs.autoLockKiosk')}</option>
            </select>
          </label>
        </div>
        <p className="mt-2 text-xs text-hud-muted">{max ? t('prefs.autoLockMax', { count: max }) : t('prefs.autoLockHint')}</p>
      </section>

      <section aria-labelledby="pref-account">
        <h3 id="pref-account" className="hud-label mb-2">{t('prefs.account')}</h3>
        <p className="text-sm">{user.email}</p>
        <p className="mb-3 text-xs text-hud-muted">{t('prefs.role')} : {t(`prefs.roles.${user.role}`)}</p>
        <Button onClick={() => void logout()}>{t('shell.logout')}</Button>
      </section>

      {user.role === 'admin' && (
        <section aria-labelledby="pref-export">
          <h3 id="pref-export" className="hud-label mb-2">{t('prefs.export')}</h3>
          <p className="mb-2 text-xs text-hud-muted">{t('prefs.exportHint')}</p>
          <Button onClick={() => void exportConfig()}><Icon name="download" size={15} />{t('prefs.export')}</Button>
          {exportError && <p role="alert" className="mt-2 text-xs text-hud-danger">{t('prefs.exportError')}</p>}
        </section>
      )}
    </div>
  );
}
