import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { Button, inputClass } from '../../components/ui';
import { Field, Notice, errText } from '../system/shared';

interface AppPassword { id: string; scope: string; label: string; createdAt: string | null; lastUsedAt: string | null }
interface Listing { available: boolean; items: AppPassword[] }

/**
 * Mots de passe d'application d'un compte : `base` = `/api/auth/app-passwords` (le mien) ou `/api/system/users/<id>/app-passwords` (admin).
 * Le secret créé est affiché une seule fois et n'est jamais relu.
 */
export function AppPasswordList({ base, canCreate = true, askPassword = false }: { base: string; canCreate?: boolean; askPassword?: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const key = ['app-passwords', base];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => apiFetch<Listing>(base) });
  const [label, setLabel] = useState(''); const [cur, setCur] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  const create = useMutation({
    mutationFn: () => apiFetch<{ password: string }>(base, { method: 'POST', json: { label: label.trim(), ...(askPassword ? { currentPassword: cur } : {}) } }),
    onSuccess: (r) => { setSecret(r.password); setLabel(''); setCur(''); refresh(); },
  });
  const revoke = useMutation({ mutationFn: (id: string) => apiFetch(`${base}/${id}`, { method: 'DELETE' }), onSuccess: () => { setSecret(null); refresh(); } });
  const when = (v: string | null) => (v ? new Date(v).toLocaleString(i18n.language) : t('common.never'));
  const valid = label.trim().length > 0 && (!askPassword || cur.length > 0);
  const failure = error ?? create.error ?? revoke.error;
  return (
    <div className="flex max-w-2xl flex-col gap-3" data-testid="app-passwords">
      {data?.items.length === 0 && <p className="text-sm text-hud-muted">{t('appPasswords.none')}</p>}
      <ul className="flex flex-col gap-1">
        {data?.items.map((p) => (
          <li key={p.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{p.label}<span className="ml-2 text-xs text-hud-muted">{t('appPasswords.lastUsed', { date: when(p.lastUsedAt) })}</span></span>
            <Button type="button" variant="danger" disabled={revoke.isPending} onClick={() => revoke.mutate(p.id)}>{t('appPasswords.revoke')}</Button>
          </li>
        ))}
      </ul>
      {secret && (
        <div className="flex flex-col gap-1 rounded-md border border-hud-ok/60 p-2">
          <p className="text-sm text-hud-ok">{t('appPasswords.once')}</p>
          <input readOnly className={`${inputClass} font-mono`} value={secret} aria-label={t('appPasswords.secret')} onFocus={(e) => e.target.select()} data-testid="app-password-secret" />
        </div>
      )}
      {canCreate && data?.available && (
        <form className="flex max-w-sm flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) { setSecret(null); create.mutate(); } }}>
          <Field label={t('appPasswords.label')}><input className={inputClass} value={label} maxLength={60} autoComplete="off" onChange={(e) => setLabel(e.target.value)} data-testid="app-password-label" /></Field>
          {askPassword && <Field label={t('profile.credentials.currentPassword')}><input type="password" className={inputClass} value={cur} autoComplete="current-password" maxLength={512} onChange={(e) => setCur(e.target.value)} /></Field>}
          <div><Button type="submit" variant="primary" disabled={!valid || create.isPending}>{t('appPasswords.create')}</Button></div>
        </form>
      )}
      {failure && <Notice kind="error">{errText(t, failure)}</Notice>}
    </div>
  );
}
