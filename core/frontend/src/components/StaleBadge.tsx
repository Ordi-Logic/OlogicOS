import { useTranslation } from 'react-i18next';

/** Signale que les données affichées datent : leur actualisation échoue. Rien à afficher sinon. */
export function StaleBadge({ stale, updatedAt }: { stale: boolean; updatedAt: number | null }) {
  const { t, i18n } = useTranslation();
  if (!stale || updatedAt === null) return null;
  return (
    <span role="status" data-testid="stale-badge" className="rounded border border-hud-warn px-1.5 py-0.5 text-xs text-hud-warn">
      {t('common.staleSince', { time: new Date(updatedAt).toLocaleTimeString(i18n.language) })}
    </span>
  );
}
