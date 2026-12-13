import { useTranslation } from 'react-i18next';
import JellyfinArt from '../components/JellyfinArt';
import { mediaLabel, type Snapshot } from '../useJellyfin';

const COUNTERS = ['movies', 'series', 'episodes', 'albums', 'songs'] as const;

export default function Libraries({ instanceId, snapshot }: { instanceId: string; snapshot: Snapshot }) {
  const { t, i18n } = useTranslation('mod:jellyfin');
  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t('libraries.title')}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {COUNTERS.map((k) => (
            <article key={k} className="flex flex-col gap-1 rounded-md border border-hud-border bg-hud-surface p-3" data-testid={`jellyfin-count-${k}`}>
              <span className="hud-label">{t(`libraries.${k}`)}</span>
              <span className="text-2xl tabular-nums">{snapshot.library[k] === null || snapshot.library[k] === undefined ? '—' : (snapshot.library[k] as number).toLocaleString(i18n.language)}</span>
            </article>
          ))}
        </div>
      </section>
      <section aria-label={t('libraries.folders')}>
        <h3 className="hud-label mb-2">{t('libraries.folders')}</h3>
        {snapshot.folders.length === 0 ? <p className="text-sm text-hud-muted">{t('libraries.foldersEmpty')}</p> : (
          <ul className="divide-y divide-hud-border/50 rounded-md border border-hud-border bg-hud-surface">
            {snapshot.folders.map((f) => (
              <li key={f.id ?? f.name} className="flex items-center justify-between gap-2 px-3 py-2 text-sm" data-testid="jellyfin-folder">
                <span className="truncate">{f.name}</span>
                <span className="shrink-0 text-xs text-hud-muted">{t(`libraries.type.${f.type}`, { defaultValue: f.type })}{f.refreshing && <span className="ml-2 text-hud-warn">{t('libraries.scanning')}</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label={t('libraries.recent')}>
        <h3 className="hud-label mb-2">{t('libraries.recent')}</h3>
        {snapshot.recent.length === 0 ? <p className="text-sm text-hud-muted">{t('libraries.recentEmpty')}</p> : (
          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {snapshot.recent.map((m) => (
              <li key={m.id} className="flex flex-col gap-1" data-testid="jellyfin-recent">
                <JellyfinArt instanceId={instanceId} itemId={m.artId} alt={m.title ?? ''} w={200} h={300} className="aspect-[2/3] w-full" />
                <span className="truncate text-xs">{mediaLabel(m)}</span>
                <span className="truncate text-xs text-hud-muted">{[m.year, m.quality].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
