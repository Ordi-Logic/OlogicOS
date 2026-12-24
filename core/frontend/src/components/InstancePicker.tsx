import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/session';
import { useInstances, useModules } from '../sdk/data';
import { useAppDeployer } from '../sdk/appDeployer';
import { useOpenInstanceCreator, useOpenInstanceEditor } from '../sdk/instanceCreator';
import { useIsPocket } from '../shell/pocket/context';
import { IconButton, inputClass } from './ui';

interface Props {
  moduleId: string;
  value?: string;
  onChange: (instanceId: string | undefined) => void;
  /** Ajoute l'entrée « Toutes les instances » (valeur undefined). */
  allowAll?: boolean;
  /** Propose « Nouvelle instance… » en dernière option (admin, vue bureau). À désactiver pour un simple filtre. */
  allowCreate?: boolean;
  /** Affiche l'icône « Configurer l'instance » à droite du sélecteur (admin, vue bureau, instance choisie). Activée par défaut. */
  allowConfigure?: boolean;
  className?: string;
  id?: string;
}

const CREATE = '__ologicos_create_instance__';
const DEPLOY = '__ologicos_deploy_instance__';

/** Sélecteur d'instance fourni par le cœur : les Workspaces des modules l'utilisent pour choisir leur cible. */
export function InstancePicker({ moduleId, value, onChange, allowAll = false, allowCreate = true, allowConfigure = true, className = '', id }: Props) {
  const { t } = useTranslation();
  const { data = [], isLoading } = useInstances(moduleId);
  const { data: modules = [] } = useModules();
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const pocket = useIsPocket();
  const openCreator = useOpenInstanceCreator();
  const openEditor = useOpenInstanceEditor();
  const deployer = useAppDeployer();
  const mod = modules.find((m) => m.id === moduleId);
  const singleton = mod?.manifest?.singleton === true;
  // Vue Pocket : pas de fenêtres, donc pas de modale de création à ouvrir.
  const canCreate = allowCreate && isAdmin && !pocket && !isLoading && !(singleton && data.length > 0);
  const canDeploy = canCreate && !!deployer && mod?.status === 'loaded' && !!mod.manifest?.deploy;
  const selected = value ? data.find((i) => i.id === value) : undefined;
  const canConfigure = allowConfigure && isAdmin && !pocket && !!selected;
  const select = (
    <select
      id={id}
      aria-label={t('widgets.instance')}
      className={`${inputClass} ${canConfigure ? 'min-w-0 flex-1' : ''} ${className}`}
      value={value ?? ''}
      disabled={isLoading}
      onChange={(e) => (e.target.value === CREATE ? openCreator(moduleId) : e.target.value === DEPLOY ? deployer?.open(moduleId) : onChange(e.target.value || undefined))}
    >
      {allowAll ? <option value="">{t('widgets.allInstances')}</option> : !value && <option value="">{data.length ? '—' : t('widgets.noInstance')}</option>}
      {data.map((i) => <option key={i.id} value={i.id}>{i.name}{i.enabled ? '' : ' (off)'}</option>)}
      {canCreate && <option value={CREATE}>{t('widgets.newInstance')}</option>}
      {canDeploy && <option value={DEPLOY}>{t('widgets.deployInstance')}</option>}
    </select>
  );
  if (!canConfigure) return select;
  return (
    <div className="flex items-center gap-1">
      {select}
      <IconButton icon="sliders" label={`${t('widgets.configureInstance')} ${selected!.name}`} onClick={() => openEditor(moduleId, selected!.id)} />
    </div>
  );
}
