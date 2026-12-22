import { useTranslation } from 'react-i18next';
import type { EventEntry } from '../useWindows';

export default function Events({ events }: { events: EventEntry[] }) {
  const { t, i18n } = useTranslation('mod:windows');
  if (!events.length) return <p className="text-sm text-hud-muted" data-testid="win-events-empty">{t('events_tab.empty')}</p>;
  return (
    <ul className="flex flex-col gap-2" data-testid="win-events">
      {events.map((e) => (
        <li key={`${e.log}:${e.recordId}`} className="rounded border border-hud-border/60 p-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`rounded border border-current px-1.5 py-0.5 ${e.level === 1 ? 'text-hud-danger' : 'text-hud-warn'}`}>{e.level === 1 ? t('events_tab.critical') : t('events_tab.error')}</span>
            <span className="text-hud-muted">{e.time ? new Date(e.time).toLocaleString(i18n.language) : '—'}</span>
            <span>{e.log}</span><span className="text-hud-muted">{e.provider}</span>
            <span className="text-hud-muted">{t('events_tab.id', { id: e.id ?? '—' })}</span>
          </div>
          {e.message && <p className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">{e.message}</p>}
        </li>))}
    </ul>
  );
}
