import { useTranslation } from 'react-i18next';
import { useOnline } from './useOnline';

/** Bandeau discret hors ligne : l'interface reste affichable, mais aucune donnée n'est jamais servie depuis un cache. */
export function OfflineBanner() {
  const { t } = useTranslation();
  const online = useOnline();
  if (online) return null;
  return (
    <div role="status" data-testid="offline-banner"
      className="hud-glass-strong pointer-events-none fixed inset-x-0 top-0 z-[9000] border-b border-hud-warn/60 px-3 pb-1 pt-[max(0.25rem,env(safe-area-inset-top))] text-center text-xs text-hud-warn">
      {t('pwa.offline')}
    </div>
  );
}
