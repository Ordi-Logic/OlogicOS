import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, useAuth } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import type { User } from '../../types';
import { Field, Notice, Section, errText } from '../system/shared';
import { useSaveProfile } from './api';
import { AppPasswordList } from './AppPasswords';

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
  const [next, setNext] = useState(''); const [again, setAgain] = useState('');
  const valid = next.length >= 8 && next === again;
  return (
    <Section title={t('profile.credentials.passwordTitle')} hint={t('system.profile.passwordHint')}>
      <form className="flex max-w-sm flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate({ newPassword: next }, { onSuccess: () => { setNext(''); setAgain(''); } }); }}>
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

/** Clés publiques SSH : authentification par clé des serveurs SFTP du portail. Seule la partie publique est saisie ; validée par le serveur. */
function SshKeys() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const save = useSaveProfile();
  const keys = user.sshPublicKeys ?? [];
  const [line, setLine] = useState('');
  const valid = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/=]+( .*)?$/.test(line.trim());
  return (
    <Section title={t('profile.credentials.sshTitle')} hint={t('profile.credentials.sshHint')}>
      {keys.length === 0 && <p className="text-sm text-hud-warn">{t('profile.credentials.sshNone')}</p>}
      <ul className="flex max-w-2xl flex-col gap-1">
        {keys.map((k) => (
          <li key={k} className="flex items-center gap-2 text-sm">
            <code className="min-w-0 flex-1 truncate text-hud-primary" title={k}>{k.split(' ').filter((_, i) => i !== 1).join(' ')} · …{k.split(' ')[1]?.slice(-12)}</code>
            <Button type="button" variant="danger" disabled={save.isPending} onClick={() => save.mutate({ sshPublicKeys: keys.filter((x) => x !== k) })}>{t('profile.credentials.sshRemove')}</Button>
          </li>
        ))}
      </ul>
      <form className="flex max-w-2xl flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate({ sshPublicKeys: [...keys, line.trim()] }, { onSuccess: () => setLine('') }); }}>
        <Field label={t('profile.credentials.sshNew')}><textarea className={`${inputClass} font-mono`} rows={3} value={line} maxLength={8192} spellCheck={false} placeholder="ssh-ed25519 AAAA… commentaire" onChange={(e) => { save.reset(); setLine(e.target.value); }} data-testid="ssh-new-key" /></Field>
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        {save.isSuccess && !line && <Notice kind="ok">{t('profile.saved')}</Notice>}
        <div><Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('profile.credentials.sshAdd')}</Button></div>
      </form>
    </Section>
  );
}

/** Mots de passe d'application (annuaire LDAP) : section absente tant que la fonctionnalité n'est pas incluse et qu'aucun n'existe. */
function LdapPasswords() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const base = '/api/auth/app-passwords';
  const { data } = useQuery({ queryKey: ['app-passwords', base], queryFn: () => apiFetch<{ available: boolean; items: unknown[] }>(base), retry: false });
  if (!data || (!data.available && !data.items?.length)) return null;
  return (
    <Section title={t('appPasswords.title')} hint={t('appPasswords.hint')}>
      <AppPasswordList base={base} askPassword={!user.authSource || user.authSource === 'local'} />
    </Section>
  );
}

export default function CredentialsSection() {
  return (<><Username /><Password /><SmbPassword /><LdapPasswords /><SshKeys /></>);
}
