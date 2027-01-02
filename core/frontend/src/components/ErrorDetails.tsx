import { useTranslation } from 'react-i18next';

/** Détail technique d'une erreur d'affichage : replié, pour le support ; le message traduit reste celui qu'on lit. */
export function ErrorDetails({ error }: { error: Error }) {
  const { t } = useTranslation();
  return (
    <details className="mt-1 text-xs text-hud-muted">
      <summary className="cursor-pointer">{t('common.errorDetails')}</summary>
      <p className="mt-1 break-words">{error.message}</p>
    </details>
  );
}
