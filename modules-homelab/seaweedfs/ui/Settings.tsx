// Optionnel : utilisé uniquement si instanceConfig.autoGenerateFromSchema = false.
// Le cœur affiche ce composant dans la fenêtre « nouvelle instance / modifier » à la place du formulaire généré.
import { useTranslation } from 'react-i18next';
import type { SettingsProps } from '@ologicos/sdk';

export default function Settings({ instance, onClose }: SettingsProps) {
  const { t } = useTranslation('mod:seaweedfs');
  return (
    <div className="text-hud-primary">
      <p>{t('settings.title')} {instance?.name}</p>
      <button type="button" className="mt-3 text-hud-muted" onClick={onClose}>{t('settings.close')}</button>
    </div>
  );
}
