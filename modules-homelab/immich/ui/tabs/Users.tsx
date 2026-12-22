import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import ConfirmDialog from '../components/ConfirmDialog';
import { base, errText, fmtBytes, send, useAction, useList, type ImmichUser } from '../useImmich';

export default function Users({ instanceId, canAct }: { instanceId: string; canAct: boolean }) {
  const { t, i18n } = useTranslation('mod:immich');
  const { items, error: loadErr, reload } = useList<ImmichUser>(instanceId, 'users', 'users');
  const { run, busy, error } = useAction();
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [del, setDel] = useState<ImmichUser | null>(null);
  const valid = f.name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim()) && f.password.length >= 8;
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const r = await run(() => send('POST', `${base(instanceId)}/users`, { name: f.name.trim(), email: f.email.trim(), password: f.password }));
    setF({ name: '', email: '', password: '' }); // le mot de passe ne reste jamais en mémoire d'interface
    if (r) void reload();
  };
  const remove = async () => {
    if (!del) return;
    await run(() => send('DELETE', `${base(instanceId)}/users/${encodeURIComponent(del.id)}`));
    setDel(null); void reload();
  };
  return (
    <div className="flex flex-col gap-3">
      {canAct && (
        <form onSubmit={(e) => void create(e)} className="grid gap-2 md:grid-cols-4" autoComplete="off">
          <input className={inputClass} value={f.name} maxLength={100} placeholder={t('users.name')} aria-label={t('users.name')} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className={inputClass} type="email" value={f.email} maxLength={254} placeholder={t('users.email')} aria-label={t('users.email')} onChange={(e) => setF({ ...f, email: e.target.value })} />
          <input className={inputClass} type="password" autoComplete="new-password" value={f.password} maxLength={256} placeholder={t('users.password')} aria-label={t('users.password')} onChange={(e) => setF({ ...f, password: e.target.value })} />
          <Button type="submit" variant="primary" disabled={busy || !valid}>{t('users.create')}</Button>
        </form>)}
      {(error || loadErr) && <p role="alert" className="text-sm text-hud-danger">{errText(t, error ?? loadErr)}</p>}
      {items === null ? <p className="text-sm text-hud-muted">{t('loading')}</p> : (
        <table className="w-full text-left text-sm">
          <thead className="text-hud-muted"><tr><th className="py-1">{t('users.name')}</th><th>{t('users.email')}</th><th>{t('users.role')}</th><th>{t('users.quota')}</th>{canAct && <th>{t('actions')}</th>}</tr></thead>
          <tbody>
            {items.map((u) => (
              <tr key={u.id} className="border-t border-hud-border tabular-nums">
                <td className="py-1">{u.name ?? '—'}</td><td>{u.email ?? '—'}</td><td>{u.isAdmin ? t('users.admin') : t('users.user')}</td>
                <td>{u.quotaBytes === null ? t('overview.unlimited') : fmtBytes(u.quotaBytes, i18n.language)}</td>
                {canAct && <td><Button disabled={busy} onClick={() => setDel(u)}>{t('users.delete')}</Button></td>}
              </tr>))}
          </tbody>
        </table>)}
      {del && <ConfirmDialog title={t('users.deleteTitle')} warning={t('users.deleteWarning', { name: del.name ?? '' })} confirmLabel={t('users.delete')} busy={busy} onCancel={() => setDel(null)} onConfirm={() => void remove()} />}
    </div>
  );
}
