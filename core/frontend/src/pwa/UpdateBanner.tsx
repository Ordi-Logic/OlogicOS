import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/session';
import { useConnection } from '../sdk/socket';
import { applyPwaUpdate, usePwa } from './register';
import { checkBuild, useBuild } from './version';

const EVERY_MS = 5 * 60_000;

/** Propose de recharger quand une nouvelle version est servie. Jamais imposé : des saisies peuvent être en cours. */
export function UpdateBanner() {
  const { t } = useTranslation();
  const active = useAuth((s) => s.status === 'authed' && !s.lock);
  const epoch = useConnection((s) => s.epoch); // reconnexion = le serveur a peut-être redémarré sur une autre version
  const latest = useBuild((s) => s.latest);
  const updateReady = usePwa((s) => s.updateReady);
  const [closed, setClosed] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return undefined;
    const check = () => { if (document.visibilityState === 'visible') void checkBuild(); };
    check();
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [active, epoch]);

  const kind = latest ?? (updateReady ? 'worker' : null);
  if (!active || !kind || closed === kind) return null;
  return (
    <div role="status" data-testid="update-banner" className="pointer-events-none fixed inset-x-0 bottom-[max(4rem,env(safe-area-inset-bottom))] z-[8900] flex justify-center px-3">
      <div className="hud-glass-strong pointer-events-auto flex items-center gap-3 rounded-md border border-hud-accent px-3 py-1.5 text-xs">
        <span>{t('pwa.updateReady')}</span>
        <button type="button" className="text-hud-primary hover:underline" onClick={() => (updateReady ? applyPwaUpdate() : window.location.reload())}>{t('pwa.updateAction')}</button>
        <button type="button" className="px-1 text-hud-muted" aria-label={t('common.close')} onClick={() => setClosed(kind)}>×</button>
      </div>
    </div>
  );
}
