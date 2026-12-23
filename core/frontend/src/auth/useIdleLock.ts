import { useEffect } from 'react';
import { getSessionId, lockSession, useAuth } from './session';
import { startKiosk } from './lock';
import { useKiosk } from '../store/kiosk';

export const ACTIVITY_KEY = 'ologicos.lastActivity';
const CHECK_MS = 5_000;
const EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

/** Délai effectif en minutes : le plus court entre la préférence et le maximum imposé par l'administrateur (0 = aucun). */
export function idleDelayMin(preference = 0, adminMax = 0): number {
  if (!adminMax) return preference;
  return preference ? Math.min(preference, adminMax) : adminMax;
}

interface Activity { sid: string; t: number }
function read(): Activity | null {
  try { return JSON.parse(localStorage.getItem(ACTIVITY_KEY) ?? 'null') as Activity | null; } catch { return null; }
}

/** Session dont l'inactivité antérieure (page fermée, poste en veille) a déjà été examinée depuis le chargement. */
let checkedSid: string | null = null;
export const resetIdleCheck = () => { checkedSid = null; };

/**
 * Verrouillage après inactivité. La dernière activité est partagée entre onglets (`localStorage`), et liée à la session :
 * une nouvelle connexion ne hérite jamais de l'inactivité de la précédente.
 */
export function useIdleLock(pocket: boolean): void {
  const user = useAuth((s) => s.user);
  const lock = useAuth((s) => s.lock);
  const kiosk = useKiosk((s) => s.active);
  const delay = idleDelayMin(user?.autoLock?.delayMin, user?.autoLockMaxMin);
  const action = pocket ? 'lock' : (user?.autoLock?.action ?? 'lock');

  useEffect(() => {
    if (!user || lock || kiosk || !delay) return;
    const sid = getSessionId() ?? user.id;
    const limit = delay * 60_000;
    let last = Date.now();
    let written = 0;
    let fired = false;

    const write = (t: number) => {
      written = t;
      try { localStorage.setItem(ACTIVITY_KEY, JSON.stringify({ sid, t })); } catch { /* stockage indisponible */ }
    };
    const idleSince = () => { const a = read(); return a?.sid === sid ? Math.max(a.t, last) : last; };
    const fire = () => {
      if (fired) return;
      fired = true;
      if (action === 'kiosk') void startKiosk();
      else void lockSession('screen').catch((e) => console.warn('[lock] verrouillage impossible', e));
    };
    const check = () => { if (Date.now() - idleSince() >= limit) fire(); };
    const onAct = () => {
      // Après une mise en veille, le premier geste ne doit pas effacer le temps d'absence.
      check();
      if (fired) return;
      last = Date.now();
      if (last - written > CHECK_MS) write(last);
    };

    const stored = read();
    if (checkedSid !== sid && stored?.sid === sid && Date.now() - stored.t >= limit) { checkedSid = sid; fire(); return; }
    checkedSid = sid;
    write(last);

    for (const ev of EVENTS) window.addEventListener(ev, onAct, { capture: true, passive: true });
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, CHECK_MS);
    return () => {
      for (const ev of EVENTS) window.removeEventListener(ev, onAct, { capture: true });
      document.removeEventListener('visibilitychange', check);
      clearInterval(timer);
    };
  }, [user, lock, kiosk, delay, action]);
}
