import { useEffect, useRef } from 'react';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { lockSession, useAuth } from './session';
import { useKiosk, type KioskParams } from '../store/kiosk';
import { resumeDesktopAutosave } from '../store/desktopSync';

/** Quitte l'affichage Kiosque (et le plein écran éventuel). Ne déverrouille rien. */
export function leaveKioskView(): void {
  useKiosk.getState().exit();
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
}

/** Entre en Kiosque : l'affichage est immédiat, le serveur verrouille la session (lecture seule). */
export async function startKiosk(params?: KioskParams): Promise<void> {
  useKiosk.getState().enter(params);
  try { await lockSession('kiosk'); } catch (e) {
    console.warn('[lock] verrouillage du Kiosque impossible', e);
    leaveKioskView();
  }
}

/** Accorde l'interface à l'état du verrou (rechargement, autre onglet, déverrouillage). */
export function useLockSync(): void {
  const lock = useAuth((s) => s.lock);
  const qc = useQueryClient();
  const previous = useRef(lock);
  useEffect(() => {
    const was = previous.current;
    previous.current = lock;
    if (lock === 'kiosk' && !useKiosk.getState().active) useKiosk.getState().enter();
    // Écran verrouillé : les requêtes en cache sont suspendues (le serveur les refuserait).
    onlineManager.setOnline(lock !== 'screen');
    if (was && !lock) {
      leaveKioskView();
      void qc.invalidateQueries();
      resumeDesktopAutosave();
    }
  }, [lock, qc]);
}
