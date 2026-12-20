import { useTranslation } from 'react-i18next';
import { Icon } from '../components/Icon';
import { useLicense } from '../store/license';

export const SUPPORT_URL = 'https://buymeacoffee.com/ordilogicw';

/** Bouton « Buy me a coffee » de l'édition community (bas à gauche). Simple lien : aucun script ni requête tierce avant le clic. */
export function SupportButton() {
  const { t } = useTranslation();
  const { data } = useLicense();
  if (data?.edition !== 'community') return null;
  return (
    <a
      href={SUPPORT_URL} target="_blank" rel="noopener noreferrer" data-testid="support-coffee" title={t('shell.supportHint')}
      className="hud-glass-strong fixed bottom-[18px] left-[18px] z-[6900] flex items-center gap-2 rounded-full border border-hud-border px-3.5 py-2 text-sm font-medium text-hud-primary shadow-hud-glow transition hover:border-hud-accent hover:text-hud-accent"
    >
      <Icon name="coffee" size={16} />
      <span>{t('shell.support')}</span>
    </a>
  );
}
