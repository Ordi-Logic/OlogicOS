import { useTranslation } from 'react-i18next';
import { useIntegrationOptions, type IntegrationCategory } from '../apps/system/integrationsApi';
import { inputClass } from './ui';

/**
 * Sélecteur d'instances de connecteurs (hub d'intégrations du cœur), pour les UI des modules.
 * `multiple` : cases à cocher (valeur = ids) ; sinon liste déroulante avec « défaut de la catégorie » (valeur = '' ou id).
 */
export function IntegrationPicker({ category, multiple = false, value, onChange, label }: {
  category: IntegrationCategory; multiple?: boolean; value: string[]; onChange: (ids: string[]) => void; label: string;
}) {
  const { t } = useTranslation();
  const { data = [], isLoading } = useIntegrationOptions(category);
  if (isLoading) return null;
  if (!data.length) return <p className="text-xs text-hud-muted">{label} — {t('integrationPicker.none')}</p>;
  if (!multiple) {
    return (
      <label className="flex flex-col gap-1 text-sm"><span className="hud-label">{label}</span>
        <select className={inputClass} value={value[0] ?? ''} onChange={(e) => onChange(e.target.value ? [e.target.value] : [])}>
          <option value="">{t('integrationPicker.default')}</option>
          {data.map((o) => <option key={o.id} value={o.id}>{o.name} ({t(`system.integrations.drivers.${o.driver}`, { defaultValue: o.driver })})</option>)}
        </select>
      </label>
    );
  }
  return (
    <fieldset className="flex flex-col gap-1 text-sm"><legend className="hud-label mb-1">{label}</legend>
      {data.map((o) => (
        <label key={o.id} className="flex items-center gap-2">
          <input type="checkbox" checked={value.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...value, o.id] : value.filter((x) => x !== o.id))} className="accent-[var(--hud-accent)]" />
          <span>{o.name}</span><span className="text-xs text-hud-muted">{t(`system.integrations.drivers.${o.driver}`, { defaultValue: o.driver })}{o.isDefault ? ` · ${t('system.integrations.default')}` : ''}</span>
        </label>
      ))}
    </fieldset>
  );
}
