import { create } from 'zustand';

/** Service worker : production uniquement (aucun SW en `vite dev`). La nouvelle version est proposée, jamais imposée. */
export const usePwa = create<{ updateReady: boolean; installEvent: BeforeInstallPromptEvent | null }>(() => ({ updateReady: false, installEvent: null }));

export interface BeforeInstallPromptEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

let waiting: ServiceWorker | null = null;

export function registerPwa(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); usePwa.setState({ installEvent: e as BeforeInstallPromptEvent }); });
  window.addEventListener('appinstalled', () => usePwa.setState({ installEvent: null }));
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      const flag = (w: ServiceWorker | null) => { if (w && navigator.serviceWorker.controller) { waiting = w; usePwa.setState({ updateReady: true }); } };
      flag(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => { if (w.state === 'installed') flag(w); });
      });
    }).catch((err) => console.warn('[pwa] service worker indisponible', err));
  });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading && waiting) { reloading = true; window.location.reload(); } });
}

/** Active la version en attente (rechargement automatique au changement de contrôleur). */
export function applyPwaUpdate(): void { waiting?.postMessage('SKIP_WAITING'); }
