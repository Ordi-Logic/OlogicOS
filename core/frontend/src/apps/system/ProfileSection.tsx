import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, refreshSession, useAuth } from '../../auth/session';
import { LOCALES } from '../../i18n';
import { changeLocale, changeTheme } from '../../shell/preferences';
import { Button, inputClass } from '../../components/ui';
import type { ThemeId } from '../../types';
import { Field, Notice, Section, errText } from './shared';
import SecuritySection from './SecuritySection';

const THEMES: ThemeId[] = ['ologicos-dark', 'ologicos-light'];

export default function ProfileSection() {
  const { t, i18n } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const [cur, setCur] = useState(''); const [next, setNext] = useState(''); const [again, setAgain] = useState('');
  const change = useMutation({
    mutationFn: () => apiFetch('/api/auth/profile', { method: 'PATCH', json: { currentPassword: cur, newPassword: next } }),
    // Les anciens jetons sont révoqués côté serveur : on récupère immédiatement la nouvelle session via le cookie renouvelé.
    onSuccess: async () => { setCur(''); setNext(''); setAgain(''); await refreshSession(); },
  });
  const valid = cur.length > 0 && next.length >= 8 && next === again;

  return (
    <div>
      <Section title={t('system.profile.identity')}>
        <p className="text-sm">{user.displayName ?? user.email}</p>
        <p className="text-xs text-hud-muted">{user.email} · {t(`prefs.roles.${user.role}`)}</p>
        <p className="text-xs text-hud-muted">{t('system.profile.access')} : {user.allowedModules === '*' || !user.allowedModules ? t('system.users.allModules') : user.allowedModules.join(', ')}</p>
      </Section>

      <Section title={t('prefs.language')}>
        <div role="group" aria-label={t('prefs.language')} className="inline-flex w-fit overflow-hidden rounded-md border border-hud-border">
          {LOCALES.map((l) => (
            <button key={l} aria-pressed={i18n.language === l} onClick={() => void changeLocale(l)}
              className={`px-4 py-1.5 text-sm uppercase ${i18n.language === l ? 'bg-hud-accent text-hud-accent-contrast' : 'hover:bg-hud-accent/15'}`}>{l}</button>
          ))}
        </div>
      </Section>

      <Section title={t('prefs.theme')} hint={t('system.profile.themeHint')}>
        <div role="radiogroup" aria-label={t('prefs.theme')} className="flex gap-3">
          {THEMES.map((id) => (
            <button key={id} role="radio" aria-checked={user.theme === id} onClick={() => void changeTheme(id, user.customTheme)}
              className={`rounded-lg border px-4 py-2 text-sm transition ${user.theme === id ? 'border-hud-accent shadow-hud-glow' : 'border-hud-border hover:border-hud-accent/60'}`}>{t(`prefs.themes.${id}`)}</button>
          ))}
        </div>
      </Section>

      <Section title={t('system.profile.password')} hint={t('system.profile.passwordHint')}>
        <form className="flex max-w-sm flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) change.mutate(); }}>
          <Field label={t('system.profile.currentPassword')}><input type="password" className={inputClass} value={cur} autoComplete="current-password" maxLength={512} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label={t('system.profile.newPassword')}><input type="password" className={inputClass} value={next} autoComplete="new-password" maxLength={512} onChange={(e) => setNext(e.target.value)} /></Field>
          <Field label={t('system.profile.confirmPassword')}><input type="password" className={inputClass} value={again} autoComplete="new-password" maxLength={512} onChange={(e) => setAgain(e.target.value)} /></Field>
          {again && next !== again && <Notice kind="error">{t('system.profile.mismatch')}</Notice>}
          {change.isError && <Notice kind="error">{errText(t, change.error)}</Notice>}
          {change.isSuccess && <Notice kind="ok">{t('system.profile.passwordChanged')}</Notice>}
          <div><Button type="submit" variant="primary" disabled={!valid || change.isPending}>{t('system.profile.changePassword')}</Button></div>
        </form>
      </Section>

      <SecuritySection />
    </div>
  );
}
