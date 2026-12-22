import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ApiError } from '../auth/session';
import { useSatellites } from '../apps/system/satellitesApi';
import type { Manifest } from '../types';

/** Permissions que le satellite sait servir par un pont vers le maître (miroir de `SATELLITE_BRIDGED`, côté serveur : `satellites/delegable.js`). */
const BRIDGED = new Set(['instances:read', 'mcp:invoke', 'realtime:user', 'realtime:session', 'ssh:federate', 'storage:access', 'satellites:fanout', 'net:listen', 'ssh:serve', 'sso:portal', 'users:resolve', 'users:verify', 'users:credential', 'instances:manage']);

/** Un module est exécutable sur un satellite si toutes ses permissions sont pontées (miroir de `delegable()` côté serveur). */
export const isDelegable = (m?: Manifest | null): boolean => Boolean(m) && !m!.singleton && (m!.permissions ?? []).every((p) => BRIDGED.has(p)) && m!.satellite?.supported !== false;

/** Message traduit d'une erreur d'assignation (codes génériques du serveur). */
export function runOnError(t: TFunction, e: unknown): string {
  const code = e instanceof ApiError ? (e.code ?? e.message) : '';
  return t(`instances.runOn.errors.${code}`, { defaultValue: t('instances.runOn.errors.generic') });
}

/**
 * « Exécuter sur » : console maître ou satellite. Masqué si le module n'est pas délégable ou s'il n'y a rien à choisir
 * (hors édition Enterprise, sans satellite, et instance déjà sur le maître).
 */
export function RunOnPicker({ manifest, value, onChange, disabled = false, error = null }: {
  manifest: Manifest | null | undefined; value: string | null; onChange: (id: string | null) => void; disabled?: boolean; error?: string | null;
}) {
  const { t } = useTranslation();
  const { data } = useSatellites(true);
  if (!isDelegable(manifest) || !data) return null;
  const choices = (data.items ?? []).filter((s) => s.status !== 'revoked' || s.id === value);
  if (!value && (!data.available || choices.length === 0)) return null;
  return (
    <div className="mb-3 flex flex-col gap-1">
      <label className="flex flex-col gap-1">
        <span className="hud-label">{t('instances.runOn.label')}</span>
        <select value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}
          className="w-full rounded-md border border-hud-border bg-hud-surface px-2.5 py-1.5 text-sm outline-none focus:border-hud-accent">
          <option value="">{t('instances.runOn.master')}</option>
          {choices.map((s) => <option key={s.id} value={s.id}>{s.name}{s.status === 'online' ? '' : ` (${t(s.status === 'revoked' ? 'instances.runOn.unavailable' : 'instances.runOn.offline')})`}</option>)}
        </select>
      </label>
      <span className="text-xs text-hud-muted">{t('instances.runOn.hint')}</span>
      {error && <p role="alert" className="text-xs text-hud-danger">{error}</p>}
    </div>
  );
}
