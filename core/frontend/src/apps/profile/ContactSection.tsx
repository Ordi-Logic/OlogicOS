import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import { Field, Notice, Section, errText } from '../system/shared';
import { useSaveProfile, type ProfilePatch } from './api';

const PHONE = /^[0-9+()\-. x]{0,30}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ContactSection() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const save = useSaveProfile();
  const [f, setF] = useState({ email: user.email, mobile: user.mobile ?? '', phone: user.phone ?? '' });
  const [pw, setPw] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => { save.reset(); setF((c) => ({ ...c, [k]: e.target.value })); };
  const emailChanged = f.email.trim().toLowerCase() !== user.email;
  const phonesOk = PHONE.test(f.mobile) && PHONE.test(f.phone);
  const patch = (): ProfilePatch => {
    const p: ProfilePatch = {};
    if (f.mobile !== (user.mobile ?? '')) p.mobile = f.mobile.trim();
    if (f.phone !== (user.phone ?? '')) p.phone = f.phone.trim();
    if (emailChanged) { p.email = f.email.trim(); p.currentPassword = pw; }
    return p;
  };
  const dirty = emailChanged || f.mobile !== (user.mobile ?? '') || f.phone !== (user.phone ?? '');
  const valid = dirty && phonesOk && EMAIL.test(f.email.trim()) && (!emailChanged || pw.length > 0);

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(patch(), { onSuccess: () => setPw('') }); }}>
      <Section title={t('profile.sections.contact')} hint={t('profile.contact.hint')}>
        <div className="grid max-w-xl gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label={t('profile.contact.email')}><input type="email" className={inputClass} value={f.email} maxLength={254} autoComplete="email" onChange={set('email')} /></Field></div>
          <Field label={t('profile.contact.mobile')}><input type="tel" className={inputClass} value={f.mobile} maxLength={30} autoComplete="tel-national" onChange={set('mobile')} /></Field>
          <Field label={t('profile.contact.phone')}><input type="tel" className={inputClass} value={f.phone} maxLength={30} autoComplete="tel" onChange={set('phone')} /></Field>
          {emailChanged && (
            <div className="sm:col-span-2"><Field label={t('profile.contact.currentPassword')}><input type="password" className={inputClass} value={pw} maxLength={512} autoComplete="current-password" onChange={(e) => setPw(e.target.value)} /></Field></div>
          )}
        </div>
        {!phonesOk && <Notice kind="error">{t('profile.contact.phoneInvalid')}</Notice>}
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        {save.isSuccess && !dirty && <Notice kind="ok">{t('profile.saved')}</Notice>}
        <div><Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('profile.save')}</Button></div>
      </Section>
    </form>
  );
}
