import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../auth/session';
import { Button } from '../../components/ui';
import { Notice, errText } from '../system/shared';

export interface ExtensionDevice { id: string; label: string; createdAt: string; lastUsedAt: string; expiresAt: string }

/** Navigateurs appairés : `base` = `/api/auth/extension/devices` (les miens) ou `/api/system/users/<id>/extension-devices` (admin). */
export function ExtensionDeviceList({ devices, base, onRevoked }: { devices: ExtensionDevice[]; base: string; onRevoked: () => void }) {
  const { t, i18n } = useTranslation();
  const revoke = useMutation({ mutationFn: (id: string) => apiFetch(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' }), onSuccess: onRevoked });
  return (
    <div className="flex flex-col gap-1">
      {devices.length === 0 && <p className="text-sm text-hud-muted">{t('extension.none')}</p>}
      <ul className="flex flex-col gap-1">
        {devices.map((d) => (
          <li key={d.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{d.label}<span className="ml-2 text-xs text-hud-muted">{t('extension.lastUsed', { date: new Date(d.lastUsedAt).toLocaleString(i18n.language) })}</span></span>
            <Button type="button" variant="danger" disabled={revoke.isPending} onClick={() => revoke.mutate(d.id)}>{t('extension.revoke')}</Button>
          </li>
        ))}
      </ul>
      {revoke.error && <Notice kind="error">{errText(t, revoke.error)}</Notice>}
    </div>
  );
}

/** Vue administrateur : n'affiche rien tant que le compte n'a appairé aucun navigateur. */
export function UserExtensionDevices({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const base = `/api/system/users/${encodeURIComponent(userId)}/extension-devices`;
  const { data } = useQuery({ queryKey: ['extension-devices', userId], queryFn: () => apiFetch<ExtensionDevice[]>(base) });
  if (!data?.length) return null;
  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-hud-border pt-3">
      <p className="hud-label">{t('extension.title')}</p>
      <ExtensionDeviceList devices={data} base={base} onRevoked={() => void qc.invalidateQueries({ queryKey: ['extension-devices', userId] })} />
    </div>
  );
}
