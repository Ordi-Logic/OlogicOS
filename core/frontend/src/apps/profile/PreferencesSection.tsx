import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth/session';
import { LOCALES } from '../../i18n';
import { changeLocale, changeTheme } from '../../shell/preferences';
import { HEX } from '../../themes/apply';
import { Button, inputClass } from '../../components/ui';
import type { ThemeId, User } from '../../types';
import { Field, Notice, Section, errText } from '../system/shared';
import { useSaveProfile } from './api';

const THEMES: ThemeId[] = ['ologicos-dark', 'ologicos-light', 'custom'];
const DATE_FORMATS = ['auto', 'dmy', 'mdy', 'ymd'] as const;
const TIME_FORMATS = ['auto', '24h', '12h'] as const;
const zones = (): string[] => { try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone'); } catch { return []; } };

/** Aperçu de « maintenant » selon les réglages régionaux choisis. */
export function formatPreview(locale: string, tz: string, date: User['dateFormat'], time: User['timeFormat']): string {
  const now = new Date();
  const timeZone = tz || undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const d = date === 'dmy' ? `${get('day')}/${get('month')}/${get('year')}` : date === 'mdy' ? `${get('month')}/${get('day')}/${get('year')}` : date === 'ymd' ? `${get('year')}-${get('month')}-${get('day')}` : new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'short' }).format(now);
  const h = Number(get('hour'));
  const tm = time === '24h' ? `${get('hour')}:${get('minute')}` : time === '12h' ? `${h % 12 || 12}:${pad(Number(get('minute')))} ${h < 12 ? 'AM' : 'PM'}` : new Intl.DateTimeFormat(locale, { timeZone, timeStyle: 'short' }).format(now);
  return `${d} ${tm}`;
}

export default function PreferencesSection() {
  const { t, i18n } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const save = useSaveProfile();
  const zoneList = useMemo(zones, []);
  const [accent, setAccent] = useState(user.customTheme?.accent ?? '#a78bfa');
  const [base, setBase] = useState<'dark' | 'light'>(user.customTheme?.base ?? 'dark');
  const [tz, setTz] = useState(user.timezone ?? '');
  const [df, setDf] = useState<NonNullable<User['dateFormat']>>(user.dateFormat ?? 'auto');
  const [tf, setTf] = useState<NonNullable<User['timeFormat']>>(user.timeFormat ?? 'auto');
  const dirty = tz !== (user.timezone ?? '') || df !== (user.dateFormat ?? 'auto') || tf !== (user.timeFormat ?? 'auto');
  const custom = HEX.test(accent) ? { base, accent } : null;
  const seg = (on: boolean) => `px-3 py-1.5 text-sm ${on ? 'bg-hud-accent text-hud-accent-contrast' : 'hover:bg-hud-accent/15'}`;

  return (
    <div>
      <p className="mb-4 text-xs text-hud-muted">{t('profile.preferences.hint')}</p>
      <Section title={t('prefs.language')}>
        <div role="group" aria-label={t('prefs.language')} className="inline-flex w-fit overflow-hidden rounded-md border border-hud-border">
          {LOCALES.map((l) => <button key={l} aria-pressed={i18n.language === l} onClick={() => void changeLocale(l)} className={`${seg(i18n.language === l)} px-4 uppercase`}>{l}</button>)}
        </div>
      </Section>

      <Section title={t('prefs.theme')}>
        <div role="radiogroup" aria-label={t('prefs.theme')} className="flex flex-wrap gap-3">
          {THEMES.map((id) => (
            <button key={id} role="radio" aria-checked={user.theme === id} onClick={() => void changeTheme(id, id === 'custom' ? custom : user.customTheme)}
              className={`rounded-lg border px-4 py-2 text-sm transition ${user.theme === id ? 'border-hud-accent shadow-hud-glow' : 'border-hud-border hover:border-hud-accent/60'}`}>{t(`prefs.themes.${id}`)}</button>
          ))}
        </div>
        {user.theme === 'custom' && (
          <div className="flex flex-wrap items-end gap-4">
            <label className="flex flex-col gap-1 text-sm">
              <span className="hud-label">{t('prefs.accent')}</span>
              <input type="color" value={HEX.test(accent) ? accent : '#22d3ee'} className="h-9 w-16 cursor-pointer rounded border border-hud-border bg-transparent"
                onChange={(e) => { setAccent(e.target.value); void changeTheme('custom', { base, accent: e.target.value }); }} />
            </label>
            <fieldset className="flex flex-col gap-1">
              <legend className="hud-label mb-1">{t('prefs.base')}</legend>
              <div className="inline-flex overflow-hidden rounded-md border border-hud-border">
                {(['dark', 'light'] as const).map((b) => (
                  <button key={b} aria-pressed={base === b} onClick={() => { setBase(b); void changeTheme('custom', { base: b, accent }); }} className={seg(base === b)}>{b === 'dark' ? t('prefs.baseDark') : t('prefs.baseLight')}</button>
                ))}
              </div>
            </fieldset>
          </div>
        )}
      </Section>

      <form onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate({ timezone: tz, dateFormat: df, timeFormat: tf }); }}>
        <Section title={t('profile.preferences.timezone')}>
          <div className="grid max-w-xl gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label={t('profile.preferences.timezone')}>
                <select className={inputClass} value={tz} onChange={(e) => { save.reset(); setTz(e.target.value); }}>
                  <option value="">{t('profile.preferences.timezoneAuto')}</option>
                  {zoneList.map((z) => <option key={z} value={z}>{z}</option>)}
                </select>
              </Field>
            </div>
            <Field label={t('profile.preferences.dateFormat')}>
              <select className={inputClass} value={df} onChange={(e) => { save.reset(); setDf(e.target.value as typeof df); }}>
                {DATE_FORMATS.map((f) => <option key={f} value={f}>{t(`profile.preferences.formats.${f}`)}</option>)}
              </select>
            </Field>
            <Field label={t('profile.preferences.timeFormat')}>
              <select className={inputClass} value={tf} onChange={(e) => { save.reset(); setTf(e.target.value as typeof tf); }}>
                {TIME_FORMATS.map((f) => <option key={f} value={f}>{t(`profile.preferences.formats.${f === '24h' ? 'h24' : f === '12h' ? 'h12' : f}`)}</option>)}
              </select>
            </Field>
          </div>
          <p className="text-xs text-hud-muted">{t('profile.preferences.preview')} : <span className="font-mono text-hud-text">{formatPreview(i18n.language, tz, df, tf)}</span></p>
          {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
          {save.isSuccess && !dirty && <Notice kind="ok">{t('profile.saved')}</Notice>}
          <div><Button type="submit" variant="primary" disabled={!dirty || save.isPending}>{t('profile.save')}</Button></div>
        </Section>
      </form>
    </div>
  );
}
