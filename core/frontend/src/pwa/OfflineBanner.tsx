import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/session';
import { useMasterNode } from '../auth/masterNode';
import { useConnection } from '../sdk/socket';
import { useOnline } from './useOnline';

/** Une reconnexion brève (renouvellement du jeton, micro-coupure) ne doit rien afficher. */
const GRACE_MS = 3000;

/** Bandeau discret hors ligne ou serveur injoignable : l'interface reste affichable, mais aucune donnée n'est jamais servie depuis un cache. */
export function OfflineBanner() {
  const { t } = useTranslation();
  const online = useOnline();
  const authed = useAuth((s) => s.status === 'authed');
  const connected = useConnection((s) => s.connected);
  const { switching } = useMasterNode(); // la bascule entre maîtres a déjà son propre bandeau
  const lost = authed && !connected && !switching;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!lost) return undefined;
    const timer = setTimeout(() => setLate(true), GRACE_MS);
    return () => { clearTimeout(timer); setLate(false); };
  }, [lost]);
  const key = !online ? 'pwa.offline' : lost && late ? 'pwa.unreachable' : null;
  if (!key) return null;
  return (
    <div role="status" data-testid="offline-banner"
      className="hud-glass-strong pointer-events-none fixed inset-x-0 top-0 z-[9000] border-b border-hud-warn/60 px-3 pb-1 pt-[max(0.25rem,env(safe-area-inset-top))] text-center text-xs text-hud-warn">
      {t(key)}
    </div>
  );
}
