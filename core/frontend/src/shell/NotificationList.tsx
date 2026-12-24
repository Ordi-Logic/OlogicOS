import { useTranslation } from 'react-i18next';
import { useNotifications } from '../store/notifications';
import { severityClass, useDescribeEvent } from './eventText';

/** Liste des notifications de la session et accès à l'historique : cloche du bureau et de la vue Pocket. */
export function NotificationList({ onHistory }: { onHistory: () => void }) {
  const { t, i18n } = useTranslation();
  const describe = useDescribeEvent();
  const items = useNotifications((s) => s.items);
  return (
    <>
      {items.length === 0 ? <p className="p-3 text-sm text-hud-muted">{t('shell.noNotifications')}</p> : (
        <ul className="max-h-80 overflow-auto">
          {items.map((e) => (
            <li key={e.id} className="border-b border-hud-border/50 p-2 last:border-0">
              <p className={`hud-label ${severityClass(e.severity).text}`}>{t(`events.severity.${e.severity}`)} · {new Date(e.ts).toLocaleTimeString(i18n.language)}</p>
              <p className="break-words text-sm">{describe(e)}</p>
            </li>
          ))}
        </ul>
      )}
      <button className="w-full rounded-md p-2 text-center text-xs text-hud-primary hover:bg-hud-accent/15" onClick={onHistory}>{t('apps.events')}</button>
    </>
  );
}
