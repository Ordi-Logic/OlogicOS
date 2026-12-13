import { useEffect, useState } from 'react';
import { useDesktop } from '../../store/desktop';
import { useDesktopAlertsStore, isCritical, desktopsOfAlert, type AlertRec } from '../../store/desktopAlerts';
import { KIOSK_CHROME_MS, KIOSK_RESUME_MS, useKiosk } from '../../store/kiosk';

const JITTER_PX = 4;

/** Alertes critiques (error/critical) non acquittées, la plus ancienne d'abord. */
export function selectCriticalAlerts(alerts: Record<string, AlertRec>): AlertRec[] {
  return Object.values(alerts).filter((a) => isCritical(a) && !a.acked).sort((a, b) => a.ts.localeCompare(b.ts));
}

/**
 * Activité de l'utilisateur : souris/clavier/tactile ⇒ rotation en pause (reprise après `KIOSK_RESUME_MS` d'inactivité)
 * et barres visibles `KIOSK_CHROME_MS`. Un simple tremblement de la souris (< 4 px) est ignoré.
 */
export function useKioskActivity(): void {
  const active = useKiosk((s) => s.active);
  useEffect(() => {
    if (!active) return;
    const { setPaused, setChromeVisible } = useKiosk.getState();
    let resume: ReturnType<typeof setTimeout> | undefined;
    let chrome: ReturnType<typeof setTimeout> | undefined;
    let last: { x: number; y: number } | null = null;

    const touch = (showChrome: boolean) => {
      setPaused(true);
      clearTimeout(resume);
      resume = setTimeout(() => setPaused(false), KIOSK_RESUME_MS);
      if (showChrome) {
        setChromeVisible(true);
        clearTimeout(chrome);
        chrome = setTimeout(() => setChromeVisible(false), KIOSK_CHROME_MS);
      }
    };
    const onMove = (e: PointerEvent) => {
      if (last && Math.hypot(e.clientX - last.x, e.clientY - last.y) < JITTER_PX) return;
      last = { x: e.clientX, y: e.clientY };
      touch(true);
    };
    const onAct = () => touch(true);
    window.addEventListener('pointermove', onMove);
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.addEventListener(ev, onAct, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.removeEventListener(ev, onAct);
      clearTimeout(resume); clearTimeout(chrome);
      setPaused(false); setChromeVisible(false);
    };
  }, [active]);
}

/** Rotation automatique des bureaux. Retourne `running` (la barre de progression ne s'anime que si la rotation tourne). */
export function useKioskCycle(): { running: boolean; locked: boolean } {
  const { active, cycle, intervalSec, paused, lockOnCritical } = useKiosk();
  const activeId = useDesktop((s) => s.activeId);
  const count = useDesktop((s) => s.desktops.length);
  const critical = useDesktopAlertsStore((s) => selectCriticalAlerts(s.alerts).length > 0);
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  const locked = active && lockOnCritical && critical;
  const running = active && cycle && count > 1 && !paused && !hidden && !locked;
  useEffect(() => {
    if (!running) return;
    // `activeId` dans les dépendances : tout changement de bureau (auto ou manuel) relance le délai complet.
    const id = setTimeout(() => useDesktop.getState().switchTo({ delta: 1 }), intervalSec * 1000);
    return () => clearTimeout(id);
  }, [running, intervalSec, activeId]);
  return { running, locked };
}

/** Verrou sur alerte critique (option) : à l'apparition d'une nouvelle alerte, bascule sur un bureau concerné. */
export function useKioskCriticalLock(): void {
  const active = useKiosk((s) => s.active);
  const lock = useKiosk((s) => s.lockOnCritical);
  useEffect(() => {
    if (!active || !lock) return;
    const seen = new Set(selectCriticalAlerts(useDesktopAlertsStore.getState().alerts).map((a) => `${a.key}@${a.ts}`));
    return useDesktopAlertsStore.subscribe((s) => {
      for (const a of selectCriticalAlerts(s.alerts)) {
        const k = `${a.key}@${a.ts}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const { desktops, activeId, switchTo } = useDesktop.getState();
        const targets = desktopsOfAlert(desktops, a);
        if (targets.length && !targets.some((d) => d.id === activeId)) switchTo({ id: targets[0]!.id });
      }
    });
  }, [active, lock]);
}
