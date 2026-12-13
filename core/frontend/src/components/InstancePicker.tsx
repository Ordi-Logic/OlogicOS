import { useTranslation } from 'react-i18next';
import { useInstances } from '../sdk/data';
import { inputClass } from './ui';

interface Props {
  moduleId: string;
  value?: string;
  onChange: (instanceId: string | undefined) => void;
  /** Ajoute l'entrée « Toutes les instances » (valeur undefined). */
  allowAll?: boolean;
  className?: string;
  id?: string;
}

/** Sélecteur d'instance fourni par le cœur : les Workspaces des modules l'utilisent pour choisir leur cible. */
export function InstancePicker({ moduleId, value, onChange, allowAll = false, className = '', id }: Props) {
  const { t } = useTranslation();
  const { data = [], isLoading } = useInstances(moduleId);
  return (
    <select
      id={id}
      aria-label={t('widgets.instance')}
      className={`${inputClass} ${className}`}
      value={value ?? ''}
      disabled={isLoading}
      onChange={(e) => onChange(e.target.value || undefined)}
    >
      {allowAll ? <option value="">{t('widgets.allInstances')}</option> : !value && <option value="">{data.length ? '—' : t('widgets.noInstance')}</option>}
      {data.map((i) => <option key={i.id} value={i.id}>{i.name}{i.enabled ? '' : ' (off)'}</option>)}
    </select>
  );
}
