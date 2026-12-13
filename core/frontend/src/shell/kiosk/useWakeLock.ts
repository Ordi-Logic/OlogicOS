import { useEffect } from 'react';
import { useKiosk } from '../../store/kiosk';

interface WakeLockSentinelLike { release: () => Promise<void>; addEventListener: (t: 'release', fn: () => void) => void }
interface WakeLockApi { request: (type: 'screen') => Promise<WakeLockSentinelLike> }

/**
 * Empêche la mise en veille de l'écran tant que le mode Kiosque est actif (Screen Wake Lock API).
 * Le verrou est libéré par le navigateur quand l'onglet est masqué : il est repris au retour.
 * API absente ou refusée (contexte non sécurisé = HTTP hors localhost) : l'état est signalé, le kiosque continue.
 */
export function useWakeLock(): void {
  const active = useKiosk((s) => s.active);
  const setState = useKiosk((s) => s.setWakeLock);

  useEffect(() => {
    if (!active) return;
    const api = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
    if (!api) { setState('unsupported'); return; }
    let sentinel: WakeLockSentinelLike | null = null;
    let stopped = false;

    const acquire = async () => {
      if (stopped || sentinel || document.visibilityState === 'hidden') return;
      try {
        const s = await api.request('screen');
        if (stopped) { void s.release().catch(() => undefined); return; }
        sentinel = s;
        s.addEventListener('release', () => { if (sentinel === s) sentinel = null; });
        setState('active');
      } catch {
        setState('failed');
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void acquire(); };

    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      const s = sentinel; sentinel = null;
      void s?.release().catch(() => undefined);
    };
  }, [active, setState]);
}
