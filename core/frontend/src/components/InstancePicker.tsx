import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/session';
import { useInstances, useModules } from '../sdk/data';
import { useOpenInstanceCreator } from '../sdk/instanceCreator';
import { useIsPocket } from '../shell/pocket/context';
import { inputClass } from './ui';

interface Props {
  moduleId: string;
  value?: string;
  onChange: (instanceId: string | undefined) => void;
  /** Ajoute l'entrée « Toutes les instances » (valeur undefined). */
  allowAll?: boolean;
  /** Propose « Nouvelle instance… » en dernière option (admin, vue bureau). À désactiver pour un simple filtre. */
  allowCreate?: boolean;
  className?: string;
  id?: string;
}

const CREATE = '__ologicos_create_instance__';

/** Sélecteur d'instance fourni par le cœur : les Workspaces des modules l'utilisent pour choisir leur cible. */
export function InstancePicker({ moduleId, value, onChange, allowAll = false, allowCreate = true, className = '', id }: Props) {
  const { t } = useTranslation();
  const { data = [], isLoading } = useInstances(moduleId);
  const { data: modules = [] } = useModules();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const pocket = useIsPocket();
  const openCreator = useOpenInstanceCreator();
  const singleton = modules.find((m) => m.id === moduleId)?.manifest?.singleton === true;
  // Vue Pocket : pas de fenêtres, donc pas de modale de création à ouvrir.
  const canCreate = allowCreate && isAdmin && !pocket && !isLoading && !(singleton && data.length > 0);
  return (
    <select
      id={id}
      aria-label={t('widgets.instance')}
      className={`${inputClass} ${className}`}
      value={value ?? ''}
      disabled={isLoading}
      onChange={(e) => (e.target.value === CREATE ? openCreator(moduleId) : onChange(e.target.value || undefined))}
    >
      {allowAll ? <option value="">{t('widgets.allInstances')}</option> : !value && <option value="">{data.length ? '—' : t('widgets.noInstance')}</option>}
      {data.map((i) => <option key={i.id} value={i.id}>{i.name}{i.enabled ? '' : ' (off)'}</option>)}
      {canCreate && <option value={CREATE}>{t('widgets.newInstance')}</option>}
    </select>
  );
}
