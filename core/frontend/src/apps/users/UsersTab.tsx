import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch, useAuth } from '../../auth/session';
import { useModules } from '../../sdk/data';
import { tm } from '../../i18n';
import { Button, IconButton, Modal, inputClass } from '../../components/ui';
import { Icon } from '../../components/Icon';
import type { Role } from '../../types';
import { Field, Notice, errText } from '../system/shared';
import { AppPasswordList } from '../profile/AppPasswords';
import { UserExtensionDevices } from '../profile/ExtensionDevices';

interface AdminUser { id: string; email: string; username: string | null; displayName: string; role: Role; locale: 'fr' | 'en'; isActive: boolean; allowedModules: '*' | string[]; lastLoginAt: string | null; twoFactorEnabled?: boolean; groupIds?: string[]; serviceOnly?: boolean; authSource?: string }
interface GroupRef { id: string; name: string }
const QK = ['system-users'];

/** Nombre d'entrées privées du coffre que la suppression effacera (jamais leurs noms). */
function PrivateVaultWarning({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const { data } = useQuery({ queryKey: ['deletion-summary', userId], queryFn: () => apiFetch<{ privateCredentials?: number }>(`/api/system/users/${encodeURIComponent(userId)}/deletion-summary`), gcTime: 0 });
  return data?.privateCredentials ? <p className="mt-2 text-sm text-hud-warn">{t('system.users.deletePrivateVault', { count: data.privateCredentials })}</p> : null;
}
const ROLES: Role[] = ['admin', 'operator', 'viewer'];
const BADGE: Record<Role, string> = { admin: 'border-hud-danger/60 text-hud-danger', operator: 'border-hud-warn/60 text-hud-warn', viewer: 'border-hud-ok/60 text-hud-ok' };

type Mode = { kind: 'reset2fa'; user: AdminUser } | { kind: 'create' } | { kind: 'edit'; user: AdminUser } | { kind: 'reset'; user: AdminUser } | { kind: 'delete'; user: AdminUser };

function UserForm({ initial, onClose }: { initial?: AdminUser; onClose: () => void }) {
  const { t } = useTranslation();
  const me = useAuth((s) => s.user?.id);
  const qc = useQueryClient();
  const { data: modules = [] } = useModules();
  const [email, setEmail] = useState(initial?.email ?? '');
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>(initial?.role ?? 'viewer');
  const [locale, setLocale] = useState<'fr' | 'en'>(initial?.locale ?? 'fr');
  const [isActive, setActive] = useState(initial?.isActive ?? true);
  const { data: groups = [] } = useQuery({ queryKey: ['system-groups'], queryFn: () => apiFetch<GroupRef[]>('/api/system/groups') });
  const [groupIds, setGroupIds] = useState<string[]>(initial?.groupIds ?? []);
  const [serviceOnly, setServiceOnly] = useState(initial?.serviceOnly ?? false);
  const [all, setAll] = useState(!Array.isArray(initial?.allowedModules));
  const [picked, setPicked] = useState<string[]>(Array.isArray(initial?.allowedModules) ? initial.allowedModules : []);
  const allowedModules = role === 'admin' || all ? '*' : picked;
  const body = serviceOnly ? { serviceOnly: true, groupIds } : { serviceOnly: false, role, allowedModules, groupIds };
  const save = useMutation({
    mutationFn: () => initial
      ? apiFetch(`/api/system/users/${initial.id}`, { method: 'PATCH', json: { displayName: displayName.trim(), isActive, defaultLanguage: locale, ...body } })
      : apiFetch('/api/system/users', { method: 'POST', json: { email: email.trim(), displayName: displayName.trim() || undefined, password, role: serviceOnly ? 'viewer' : role, isActive, defaultLanguage: locale, ...body } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: QK }); void qc.invalidateQueries({ queryKey: ['system-groups-full'] }); onClose(); },
  });
  const valid = (initial || (/^\S+@\S+$/.test(email) && password.length >= 8)) && displayName.length <= 80 && (serviceOnly || role === 'admin' || all || picked.length > 0);
  return (
    <Modal title={initial ? t('system.users.editTitle', { name: initial.displayName }) : t('system.users.createTitle')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }}>
        {!initial && <Field label={t('system.users.email')}><input type="email" className={inputClass} value={email} maxLength={254} autoComplete="off" onChange={(e) => setEmail(e.target.value)} /></Field>}
        <Field label={t('system.users.displayName')}><input className={inputClass} value={displayName} maxLength={80} autoComplete="off" onChange={(e) => setDisplayName(e.target.value)} /></Field>
        {!initial && <Field label={t('system.users.password')} hint={t('system.users.passwordHint')}><input type="password" className={inputClass} value={password} maxLength={512} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} /></Field>}
        <label className="flex items-start gap-2 text-sm" data-testid="user-service-only">
          <input type="checkbox" checked={serviceOnly} disabled={initial?.id === me} onChange={(e) => setServiceOnly(e.target.checked)} className="mt-0.5 accent-[var(--hud-accent)]" />
          <span>{t('usersApp.serviceOnly')}<span className="block text-xs text-hud-muted">{t('usersApp.serviceOnlyHint')}</span></span>
        </label>
        {initial?.authSource && initial.authSource !== 'local' && <p className="rounded-md border border-hud-border p-2 text-xs text-hud-muted" data-testid="external-hint">{t('usersApp.externalHint')}</p>}
        {!serviceOnly && <Field label={t('system.users.role')} hint={t(`system.users.roleHelp.${role}`)}>
          <select className={inputClass} value={role} onChange={(e) => setRole(e.target.value as Role)}>{ROLES.map((r) => <option key={r} value={r}>{t(`prefs.roles.${r}`)}</option>)}</select>
        </Field>}
        <Field label={t('system.users.language')}>
          <select className={inputClass} value={locale} onChange={(e) => setLocale(e.target.value as 'fr' | 'en')}><option value="fr">Français</option><option value="en">English</option></select>
        </Field>
        {groups.length > 0 && (
          <fieldset className="flex flex-col gap-1.5" data-testid="user-groups">
            <legend className="hud-label mb-1">{t('usersApp.groups')}</legend>
            {groups.map((g) => (
              <label key={g.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={groupIds.includes(g.id)} onChange={(e) => setGroupIds((p) => (e.target.checked ? [...p, g.id] : p.filter((x) => x !== g.id)))} className="accent-[var(--hud-accent)]" />{g.name}</label>
            ))}
          </fieldset>
        )}
        {!serviceOnly && role !== 'admin' && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="hud-label mb-1">{t('system.users.modules')}</legend>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.users.allModules')}</label>
            {!all && modules.filter((m) => m.status === 'loaded').map((m) => (
              <label key={m.id} className="ml-5 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={picked.includes(m.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))} className="accent-[var(--hud-accent)]" />
                {tm(m.id, m.manifest?.name, m.id)}
              </label>
            ))}
          </fieldset>
        )}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} className="accent-[var(--hud-accent)]" />{t('system.users.active')}</label>
        {save.isError && <Notice kind="error">{errText(t, save.error)}</Notice>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!valid || save.isPending}>{t('common.save')}</Button></div>
      </form>
      {initial && (
        <div className="mt-3 flex flex-col gap-2 border-t border-hud-border pt-3">
          <p className="hud-label">{t('appPasswords.title')}</p>
          <AppPasswordList base={`/api/system/users/${initial.id}/app-passwords`} canCreate={initial.serviceOnly === true} />
        </div>
      )}
      {initial && <UserExtensionDevices userId={initial.id} />}
    </Modal>
  );
}

/** Lien à usage unique (24 h) que l'admin transmet : l'utilisateur choisit lui-même son mot de passe. */
function ResetLink({ user }: { user: AdminUser }) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  const link = useMutation({ mutationFn: () => apiFetch<{ path: string; expiresAt: string }>(`/api/system/users/${user.id}/password-reset-link`, { method: 'POST' }), onSuccess: () => setCopied(false) });
  const url = link.data ? `${window.location.origin}${link.data.path}` : '';
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); } catch { /* presse-papiers indisponible (HTTP) : le champ reste sélectionnable */ } };
  return (
    <div className="flex flex-col gap-2 border-t border-hud-border pt-3">
      <p className="text-xs text-hud-muted">{t('usersApp.resetLink.hint')}</p>
      {!link.data && <Button disabled={link.isPending} onClick={() => link.mutate()}>{t('usersApp.resetLink.create')}</Button>}
      {link.data && (<>
        <input readOnly className={`${inputClass} font-mono text-xs`} value={url} aria-label={t('usersApp.resetLink.label')} onFocus={(e) => e.target.select()} />
        <Button onClick={() => void copy()}><Icon name="copy" size={15} />{copied ? t('usersApp.resetLink.copied') : t('usersApp.resetLink.copy')}</Button>
        <p className="text-xs text-hud-muted">{t('usersApp.resetLink.expires', { date: new Date(link.data.expiresAt).toLocaleString(i18n.language) })}</p>
      </>)}
      {link.isError && <Notice kind="error">{errText(t, link.error)}</Notice>}
    </div>
  );
}

function ResetDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const reset = useMutation({ mutationFn: () => apiFetch(`/api/system/users/${user.id}`, { method: 'PATCH', json: { password } }), onSuccess: onClose });
  return (
    <Modal title={t('system.users.resetTitle', { name: user.displayName })} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (password.length >= 8) reset.mutate(); }}>
        <p className="text-xs text-hud-muted">{t('system.users.resetHint')}</p>
        <Field label={t('system.users.newPassword')}><input type="password" className={inputClass} value={password} maxLength={512} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} /></Field>
        {reset.isError && <Notice kind="error">{errText(t, reset.error)}</Notice>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={password.length < 8 || reset.isPending}>{t('system.users.reset')}</Button></div>
      </form>
      {!user.serviceOnly && user.isActive && (!user.authSource || user.authSource === 'local') && <div className="mt-3"><ResetLink user={user} /></div>}
    </Modal>
  );
}

export default function UsersTab() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const me = useAuth((s) => s.user?.id);
  const { data = [], isLoading, isError } = useQuery({ queryKey: QK, queryFn: () => apiFetch<AdminUser[]>('/api/system/users') });
  const { data: groupList = [] } = useQuery({ queryKey: ['system-groups'], queryFn: () => apiFetch<GroupRef[]>('/api/system/groups') });
  const groupName = new Map(groupList.map((g) => [g.id, g.name]));
  const [mode, setMode] = useState<Mode | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/system/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: QK }); setMode(null); },
  });
  const reset2fa = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/system/users/${id}/reset-2fa`, { method: 'POST' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: QK }); setMode(null); },
  });
  const when = (v: string | null) => (v ? new Date(v).toLocaleString(i18n.language) : t('common.never'));

  return (
    <div>
      <div className="mb-3 flex items-start justify-between gap-3">
        <p className="text-xs text-hud-muted">{t('system.users.intro')}</p>
        <Button variant="primary" className="shrink-0 whitespace-nowrap" onClick={() => setMode({ kind: 'create' })}><Icon name="plus" size={15} />{t('system.users.new')}</Button>
      </div>
      {isLoading ? <p className="text-sm text-hud-muted">{t('common.loading')}</p>
        : isError ? <Notice kind="error">{t('system.errors.generic')}</Notice>
        : (
          <div className="overflow-auto">
            <table className="w-full text-sm">
              <thead><tr className="hud-label text-left">{['user', 'role', 'groups', 'modules', 'status', 'lastLogin'].map((c) => <th key={c} className="px-2 py-1.5 font-normal first:pl-0">{t(`system.users.col.${c}`)}</th>)}<th /></tr></thead>
              <tbody>
                {data.map((u) => (
                  <tr key={u.id} className={`border-t border-hud-border/60 ${u.isActive ? '' : 'opacity-60'}`}>
                    <td className="py-2 pr-2"><div className="font-medium">{u.displayName}{u.id === me && <span className="ml-1 text-xs text-hud-muted">({t('system.users.you')})</span>}</div><div className="text-xs text-hud-muted">{u.email}{u.authSource && u.authSource !== 'local' && <span className="ml-1.5 rounded border border-hud-border px-1 py-0.5" data-testid="badge-external">{t('usersApp.externalBadge')}</span>}</div></td>
                    <td className="px-2">{u.serviceOnly ? <span className="rounded border border-hud-border px-1.5 py-0.5 text-xs text-hud-muted" data-testid="badge-service">{t('usersApp.serviceBadge')}</span> : <span className={`rounded border px-1.5 py-0.5 text-xs ${BADGE[u.role]}`}>{t(`prefs.roles.${u.role}`)}</span>}</td>
                    <td className="px-2 text-xs">{(u.groupIds ?? []).map((id) => groupName.get(id)).filter(Boolean).join(', ') || '—'}</td>
                    <td className="px-2 text-xs">{u.serviceOnly ? '—' : u.role === 'admin' || u.allowedModules === '*' ? t('system.users.allModules') : u.allowedModules.join(', ')}</td>
                    <td className="px-2 text-xs"><span className={u.isActive ? 'text-hud-ok' : 'text-hud-warn'}>{u.isActive ? t('system.users.statusActive') : t('system.users.statusSuspended')}</span></td>
                    <td className="px-2 text-xs text-hud-muted">{when(u.lastLoginAt)}</td>
                    <td className="pl-2"><div className="flex items-center justify-end gap-0.5">
                      <IconButton icon="edit" label={`${t('common.edit')} ${u.displayName}`} onClick={() => setMode({ kind: 'edit', user: u })} />
                      <IconButton icon="key" label={`${t('system.users.reset')} ${u.displayName}`} onClick={() => setMode({ kind: 'reset', user: u })} />
                      {u.twoFactorEnabled && <IconButton icon="shield" label={`${t('system.users.reset2fa')} ${u.displayName}`} onClick={() => setMode({ kind: 'reset2fa', user: u })} />}
                      {u.id !== me && <IconButton icon="trash" label={`${t('common.delete')} ${u.displayName}`} onClick={() => setMode({ kind: 'delete', user: u })} className="hover:!text-hud-danger" />}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {mode?.kind === 'create' && <UserForm onClose={() => setMode(null)} />}
      {mode?.kind === 'edit' && <UserForm initial={mode.user} onClose={() => setMode(null)} />}
      {mode?.kind === 'reset' && <ResetDialog user={mode.user} onClose={() => setMode(null)} />}
      {mode?.kind === 'reset2fa' && (
        <Modal title={t('system.users.reset2faTitle')} onClose={() => setMode(null)}>
          <p className="text-sm">{t('system.users.reset2faConfirm', { name: mode.user.displayName })}</p>
          {reset2fa.isError && <div className="mt-2"><Notice kind="error">{errText(t, reset2fa.error)}</Notice></div>}
          <div className="mt-4 flex justify-end gap-2"><Button onClick={() => setMode(null)}>{t('common.cancel')}</Button><Button variant="danger" disabled={reset2fa.isPending} onClick={() => reset2fa.mutate(mode.user.id)}>{t('system.users.reset2fa')}</Button></div>
        </Modal>
      )}
      {mode?.kind === 'delete' && (
        <Modal title={t('system.users.deleteTitle')} onClose={() => setMode(null)}>
          <p className="text-sm">{t('system.users.deleteConfirm', { name: mode.user.displayName })}</p>
          <PrivateVaultWarning userId={mode.user.id} />
          {del.isError && <div className="mt-2"><Notice kind="error">{errText(t, del.error)}</Notice></div>}
          <div className="mt-4 flex justify-end gap-2"><Button onClick={() => setMode(null)}>{t('common.cancel')}</Button><Button variant="danger" disabled={del.isPending} onClick={() => del.mutate(mode.user.id)}>{t('common.delete')}</Button></div>
        </Modal>
      )}
    </div>
  );
}
