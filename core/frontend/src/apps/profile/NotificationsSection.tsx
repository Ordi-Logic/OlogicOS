import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import type { User } from '../../types';
import { Field, Notice, Section, errText } from '../system/shared';
import { useSaveProfile } from './api';

type N = NonNullable<User['notifications']>;
const DEFAULTS: N = { inApp: true, email: false, sound: false, minSeverity: 'warning' };

export default function NotificationsSection() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const save = useSaveProfile();
  const saved: N = { ...DEFAULTS, ...user.notifications };
  const [n, setN] = useState<N>(saved);
  const dirty = (Object.keys(n) as (keyof N)[]).some((k) => n[k] !== saved[k]);
  const toggle = (k: 'inApp' | 'email' | 'sound') => (
    <label key={k} className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={n[k]} onChange={(e) => { save.reset(); setN((c) => ({ ...c, [k]: e.target.checked })); }} />{t(`profile.notifications.${k}`)}
    </label>
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate({ notifications: n }); }}>
      <Section title={t('profile.sections.notifications')} hint={t('profile.notifications.hint')}>
        {(['inApp', 'email', 'sound'] as const).map(toggle)}
        <div className="max-w-xs">
          <Field label={t('profile.notifications.minSeverity')}>
            <select className={inputClass} value={n.minSeverity} onChange={(e) => { save.reset(); setN((c) => ({ ...c, minSeverity: e.target.value as N['minSeverity'] })); }}>
              {(['info', 'warning', 'error', 'critical'] as const).map((s) => <option key={s} value={s}>{t(`profile.notifications.severity.${s}`)}</option>)}
            </select>
          </Field>
        </div>
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        {save.isSuccess && !dirty && <Notice kind="ok">{t('profile.saved')}</Notice>}
        <div><Button type="submit" variant="primary" disabled={!dirty || save.isPending}>{t('profile.save')}</Button></div>
      </Section>
    </form>
  );
}
