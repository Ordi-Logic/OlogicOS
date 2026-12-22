import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, HudPanel } from '@ologicos/sdk';
import { base, errText, post, type HA, type UpdateItem, type Updates } from '../useHomeAssistant';

/** Mises à jour disponibles (Core, OS, add-ons, HACS…) : installation avec sauvegarde préalable, ou ignorance de la version. */
export default function UpdatesTab({ instanceId, ha, updates }: { instanceId: string; ha: HA; updates: Updates }) {
  const { t } = useTranslation('mod:home-assistant');
  const [backup, setBackup] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (u: UpdateItem, kind: 'install' | 'skip') => {
    if (kind === 'install' && !window.confirm(t('updates.confirmInstall', { name: u.title, from: u.installed ?? '?', to: u.latest ?? '?' }))) return;
    setBusy(u.entityId); setError(null); setNotice(null);
    try {
      await post(`${base(instanceId)}/updates/${u.entityId}/${kind}`, kind === 'install' && u.supportsBackup ? { backup: backup[u.entityId] ?? true } : {});
      setNotice(t(kind === 'install' ? 'updates.started' : 'updates.skippedNotice', { name: u.title }));
      await updates.reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'error'); } finally { setBusy(null); }
  };

  const items = updates.data?.updates ?? [];
  return (
    <div className="flex flex-col gap-3" data-testid="ha-updates">
      {updates.error && <p role="alert" className="text-sm text-hud-danger">{t('loadError')}</p>}
      {updates.data && items.length === 0 && <p className="text-sm text-hud-ok" data-testid="ha-updates-none">{t('updates.upToDate')}</p>}
      {items.map((u) => (
        <HudPanel key={u.entityId} title={u.title}>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="tabular-nums" data-testid="ha-update-versions">{u.installed ?? '?'} <span aria-hidden="true">→</span> <span className="text-hud-warn">{u.latest ?? '?'}</span></span>
            {u.releaseUrl && <a href={u.releaseUrl} target="_blank" rel="noreferrer noopener" className="text-hud-primary underline">{t('updates.notes')}</a>}
            {u.inProgress && <span role="status" className="text-hud-warn">{u.progress !== null ? t('updates.installingPct', { pct: u.progress }) : t('updates.installing')}</span>}
            <span className="ml-auto flex items-center gap-2">
              {u.supportsBackup && (
                <label className="flex items-center gap-1 text-xs text-hud-muted">
                  <input type="checkbox" checked={backup[u.entityId] ?? true} disabled={!ha.canAct || u.inProgress} onChange={(e) => setBackup((b) => ({ ...b, [u.entityId]: e.target.checked }))} />
                  {t('updates.backupFirst')}
                </label>)}
              <Button disabled={!ha.canAct || !u.canInstall || u.inProgress || busy === u.entityId} onClick={() => void run(u, 'install')}>{t('updates.install')}</Button>
              <Button disabled={!ha.canAct || u.inProgress || busy === u.entityId} onClick={() => void run(u, 'skip')}>{t('updates.skip')}</Button>
            </span>
          </div>
          {u.releaseSummary && <p className="mt-2 text-xs text-hud-muted">{u.releaseSummary}</p>}
        </HudPanel>))}
      {notice && <p role="status" className="text-sm text-hud-ok">{notice}</p>}
      {error && <p role="alert" className="text-sm text-hud-danger">{errText(t, error)}</p>}
    </div>
  );
}
