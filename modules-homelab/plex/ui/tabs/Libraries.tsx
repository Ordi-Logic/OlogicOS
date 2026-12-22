import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ologicos/sdk';
import PlexArt from '../components/PlexArt';
import { base, errText, mediaLabel, post, useAction, type Snapshot } from '../usePlex';

export default function Libraries({ instanceId, snapshot, canAct, onChanged }: { instanceId: string; snapshot: Snapshot; canAct: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation('mod:plex');
  const { run, busy, error } = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const scan = async (id: string, name: string) => {
    const r = await run(() => post(`${base(instanceId)}/libraries/${id}/scan`));
    if (r) { setNotice(t('libraries.scanned', { name })); onChanged(); }
  };
  return (
    <div className="flex flex-col gap-4">
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
      <section aria-label={t('libraries.title')}>
        {snapshot.libraries.length === 0 ? <p className="text-sm text-hud-muted">{t('libraries.empty')}</p> : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {snapshot.libraries.map((l) => (
              <article key={l.id} className="flex flex-col gap-1 rounded-md border border-hud-border bg-hud-surface p-3" data-testid="plex-library">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="truncate text-hud-primary">{l.title}</h3>
                  <span className="text-xs text-hud-muted">{t(`libraries.type.${l.type}`, { defaultValue: l.type })}</span>
                </div>
                <p className="text-2xl tabular-nums" data-testid="plex-library-count">{l.count === null ? '—' : l.count.toLocaleString(i18n.language)}</p>
                <p className="text-xs text-hud-muted">{t('libraries.count', { count: l.count ?? 0 })}</p>
                {l.episodes !== null && <p className="text-xs text-hud-muted">{t('libraries.episodes', { count: l.episodes })}</p>}
                <p className="text-xs text-hud-muted">{l.scannedAt ? t('libraries.lastScan', { time: new Date(l.scannedAt).toLocaleString(i18n.language) }) : t('libraries.noScan')}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className={`text-xs ${l.refreshing ? 'text-hud-warn' : 'text-hud-muted'}`}>{l.refreshing ? t('libraries.scanning') : ''}</span>
                  {canAct && <Button disabled={busy || l.refreshing} onClick={() => void scan(l.id, l.title)}>{t('libraries.scan')}</Button>}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
      <section aria-label={t('libraries.recent')}>
        <h3 className="hud-label mb-2">{t('libraries.recent')}</h3>
        {snapshot.recent.length === 0 ? <p className="text-sm text-hud-muted">{t('libraries.recentEmpty')}</p> : (
          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {snapshot.recent.map((m) => (
              <li key={m.id} className="flex flex-col gap-1" data-testid="plex-recent">
                <PlexArt instanceId={instanceId} path={m.thumb} alt={m.title ?? ''} w={200} h={300} className="aspect-[2/3] w-full" />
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
