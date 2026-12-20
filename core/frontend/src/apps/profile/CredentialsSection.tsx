import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, useAuth } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import type { User } from '../../types';
import { Field, Notice, Section, errText } from '../system/shared';
import { useSaveProfile } from './api';

const USERNAME = /^[a-zA-Z0-9._-]{2,40}$/;

function Username() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const save = useSaveProfile();
  const [name, setName] = useState(user.username ?? '');
  const dirty = name.trim().toLowerCase() !== (user.username ?? '');
  const valid = dirty && USERNAME.test(name.trim());
  return (
    <Section title={t('profile.credentials.usernameTitle')} hint={t('profile.credentials.usernameHint')}>
      <form className="flex max-w-sm flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate({ username: name.trim() }); }}>
        <Field label={t('profile.credentials.username')}><input className={inputClass} value={name} maxLength={40} autoComplete="username" onChange={(e) => { save.reset(); setName(e.target.value); }} /></Field>
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        {save.isSuccess && !dirty && <Notice kind="ok">{t('profile.saved')}</Notice>}
        <div><Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('profile.save')}</Button></div>
      </form>
    </Section>
  );
}

function Password() {
  const { t } = useTranslation();
  const save = useSaveProfile();
  const [cur, setCur] = useState(''); const [next, setNext] = useState(''); const [again, setAgain] = useState('');
  const valid = cur.length > 0 && next.length >= 8 && next === again;
  return (
    <Section title={t('profile.credentials.passwordTitle')} hint={t('system.profile.passwordHint')}>
      <form className="flex max-w-sm flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate({ currentPassword: cur, newPassword: next }, { onSuccess: () => { setCur(''); setNext(''); setAgain(''); } }); }}>
        <Field label={t('system.profile.currentPassword')}><input type="password" className={inputClass} value={cur} autoComplete="current-password" maxLength={512} onChange={(e) => setCur(e.target.value)} /></Field>
        <Field label={t('system.profile.newPassword')}><input type="password" className={inputClass} value={next} autoComplete="new-password" maxLength={512} onChange={(e) => setNext(e.target.value)} /></Field>
        <Field label={t('system.profile.confirmPassword')}><input type="password" className={inputClass} value={again} autoComplete="new-password" maxLength={512} onChange={(e) => setAgain(e.target.value)} /></Field>
        {again && next !== again && <Notice kind="error">{t('system.profile.mismatch')}</Notice>}
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        {save.isSuccess && <Notice kind="ok">{t('system.profile.passwordChanged')}</Notice>}
        <div><Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('system.profile.changePassword')}</Button></div>
      </form>
    </Section>
  );
}

/** Mot de passe SMB : écrit sur la fiche utilisateur par le cœur ; le module SMB le lit lui-même. Jamais affiché ni relu. */
function SmbPassword() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const [cur, setCur] = useState(''); const [pw, setPw] = useState('');
  const [done, setDone] = useState<'saved' | 'removed' | null>(null);
  const apply = (u: User) => useAuth.getState().setUser(u);
  const set = useMutation({
    mutationFn: () => apiFetch<{ user: User }>('/api/auth/smb-password', { method: 'PUT', json: { currentPassword: cur, password: pw } }),
    onSuccess: (r) => { apply(r.user); setCur(''); setPw(''); setDone('saved'); },
  });
  const clear = useMutation({
    mutationFn: () => apiFetch<{ user: User }>('/api/auth/smb-password', { method: 'DELETE' }),
    onSuccess: (r) => { apply(r.user); setDone('removed'); },
  });
  const valid = cur.length > 0 && pw.length >= 8;
  const err = set.error ?? clear.error;
  return (
    <Section title={t('profile.credentials.smbTitle')} hint={t('profile.credentials.smbHint')}>
      <p className={`text-sm ${user.smbPasswordSet ? 'text-hud-ok' : 'text-hud-warn'}`}>{user.smbPasswordSet ? t('profile.credentials.smbSet') : t('profile.credentials.smbUnset')}</p>
      <form className="flex max-w-sm flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) { setDone(null); set.mutate(); } }}>
        <Field label={t('profile.credentials.smbNew')}><input type="password" className={inputClass} value={pw} autoComplete="new-password" maxLength={512} onChange={(e) => setPw(e.target.value)} data-testid="smb-new-password" /></Field>
        <Field label={t('profile.credentials.currentPassword')}><input type="password" className={inputClass} value={cur} autoComplete="current-password" maxLength={512} onChange={(e) => setCur(e.target.value)} /></Field>
        {err && <Notice kind="error">{errText(t, err)}</Notice>}
        {done && <Notice kind="ok">{t(done === 'saved' ? 'profile.credentials.smbSaved' : 'profile.credentials.smbRemoved')}</Notice>}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={!valid || set.isPending}>{t('profile.credentials.smbSave')}</Button>
          {user.smbPasswordSet && <Button type="button" variant="danger" disabled={clear.isPending} onClick={() => { setDone(null); clear.mutate(); }}>{t('profile.credentials.smbRemove')}</Button>}
        </div>
      </form>
    </Section>
  );
}

export default function CredentialsSection() {
  return (<><Username /><Password /><SmbPassword /></>);
}
