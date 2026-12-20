import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../auth/session';
import { Avatar } from '../../components/Avatar';
import { Button, inputClass } from '../../components/ui';
import { Field, Notice, Section, errText } from '../system/shared';
import { useSaveProfile, type ProfilePatch } from './api';

const AVATAR_PX = 128;
/** Redimensionne (recadrage centré) vers une data-URL JPEG ≈ quelques Ko. */
async function toAvatar(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 8_000_000) throw new Error('invalid');
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = AVATAR_PX;
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('invalid');
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, AVATAR_PX, AVATAR_PX);
  bmp.close?.();
  return canvas.toDataURL('image/jpeg', 0.85);
}

export default function IdentitySection() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const save = useSaveProfile();
  const file = useRef<HTMLInputElement>(null);
  const [f, setF] = useState({ firstName: user.firstName ?? '', lastName: user.lastName ?? '', displayName: user.displayName ?? '', jobTitle: user.jobTitle ?? '', organization: user.organization ?? '' });
  const [avatar, setAvatar] = useState(user.avatar ?? '');
  const [avatarError, setAvatarError] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => { save.reset(); setF((c) => ({ ...c, [k]: e.target.value })); };

  const patch = (): ProfilePatch => {
    const p: ProfilePatch = {};
    for (const k of ['firstName', 'lastName', 'jobTitle', 'organization'] as const) if (f[k] !== (user[k] ?? '')) p[k] = f[k].trim();
    const display = f.displayName.trim() || `${f.firstName} ${f.lastName}`.trim();
    if (display && display !== user.displayName) p.displayName = display;
    if (avatar !== (user.avatar ?? '')) p.avatar = avatar;
    return p;
  };
  const dirty = Object.keys(patch()).length > 0;

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0]; e.target.value = '';
    if (!picked) return;
    setAvatarError(false);
    try { setAvatar(await toAvatar(picked)); save.reset(); } catch { setAvatarError(true); }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate(patch()); }}>
      <p className="mb-4 text-xs text-hud-muted">{t('profile.identity.hint')}</p>
      <Section title={t('profile.identity.avatar')} hint={t('profile.identity.avatarHint')}>
        <div className="flex items-center gap-4">
          <Avatar user={{ ...user, avatar }} size={72} />
          <div className="flex flex-wrap gap-2">
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={t('profile.identity.avatar')} onChange={(e) => void pick(e)} />
            <Button type="button" onClick={() => file.current?.click()}>{t('profile.identity.avatarChange')}</Button>
            {avatar && <Button type="button" onClick={() => { setAvatar(''); save.reset(); }}>{t('profile.identity.avatarRemove')}</Button>}
          </div>
        </div>
        {avatarError && <Notice kind="error">{t('profile.identity.avatarInvalid')}</Notice>}
      </Section>

      <Section title={t('profile.sections.identity')}>
        <div className="grid max-w-xl gap-3 sm:grid-cols-2">
          <Field label={t('profile.identity.firstName')}><input className={inputClass} value={f.firstName} maxLength={60} autoComplete="given-name" onChange={set('firstName')} /></Field>
          <Field label={t('profile.identity.lastName')}><input className={inputClass} value={f.lastName} maxLength={60} autoComplete="family-name" onChange={set('lastName')} /></Field>
          <div className="sm:col-span-2"><Field label={t('profile.identity.displayName')} hint={t('profile.identity.displayNameHint')}><input className={inputClass} value={f.displayName} maxLength={80} onChange={set('displayName')} /></Field></div>
          <Field label={t('profile.identity.jobTitle')}><input className={inputClass} value={f.jobTitle} maxLength={80} autoComplete="organization-title" onChange={set('jobTitle')} /></Field>
          <Field label={t('profile.identity.organization')}><input className={inputClass} value={f.organization} maxLength={80} autoComplete="organization" onChange={set('organization')} /></Field>
        </div>
      </Section>

      <Section title={t('profile.identity.role')}>
        <p className="text-sm">{t(`prefs.roles.${user.role}`)}</p>
        <p className="text-xs text-hud-muted">{t('profile.identity.access')} : {user.allowedModules === '*' || !user.allowedModules ? t('system.users.allModules') : user.allowedModules.join(', ')}</p>
      </Section>

      {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
      {save.isSuccess && !dirty && <Notice kind="ok">{t('profile.saved')}</Notice>}
      <div className="mt-2 flex gap-2">
        <Button type="submit" variant="primary" disabled={!dirty || save.isPending}>{t('profile.save')}</Button>
        <Button type="button" disabled={!dirty} onClick={() => { setF({ firstName: user.firstName ?? '', lastName: user.lastName ?? '', displayName: user.displayName ?? '', jobTitle: user.jobTitle ?? '', organization: user.organization ?? '' }); setAvatar(user.avatar ?? ''); }}>{t('profile.reset')}</Button>
      </div>
    </form>
  );
}
