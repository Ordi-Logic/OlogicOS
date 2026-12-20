import { Suspense, lazy, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { bootstrap, useAuth } from './auth/session';
import { LoginScreen } from './auth/LoginScreen';
import { SsoPage } from './auth/SsoPage';
import { Desktop } from './shell/Desktop';
import { useSetupStatus } from './setup/api';
import { OfflineBanner } from './pwa/OfflineBanner';
import { useViewportMode } from './hooks/useViewportMode';
import { applyUserPreferences } from './shell/preferences';
import { connectSocket, disconnectSocket, onEvent } from './sdk/socket';
import { useDesktop } from './store/desktop';
import { clearDesktopSync, loadDesktops, startDesktopAutosave } from './store/desktopSync';
import { useNotifications, wantsNotification, playAlertSound, DEFAULT_PREFS } from './store/notifications';
import { useDesktopAlertsStore } from './store/desktopAlerts';
import { parseKioskParams, useKiosk } from './store/kiosk';
import { useWindows } from './store/windows';

// Chargés à la demande : l'assistant ne sert qu'une fois, la vue Pocket seulement sous 768 px.
const PocketShell = lazy(() => import('./shell/pocket/PocketShell').then((m) => ({ default: m.PocketShell })));
const FirstRunWizard = lazy(() => import('./setup/FirstRunWizard').then((m) => ({ default: m.FirstRunWizard })));

/** `?kiosk=true&cycle=true&interval=20` : lance le mode Kiosque au démarrage, puis retire les paramètres de l'URL. */
function startKioskFromUrl() {
  const params = parseKioskParams(window.location.search);
  if (!params) return;
  useKiosk.getState().enter(params);
  const url = new URL(window.location.href);
  for (const k of ['kiosk', 'cycle', 'interval']) url.searchParams.delete(k);
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

/** Cycle de vie de la session : hydratation au login, temps réel, persistance de la disposition, nettoyage au logout. */
function useSessionEffects() {
  const status = useAuth((s) => s.status);
  const user = useAuth((s) => s.user);
  const qc = useQueryClient();
  const current = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (status === 'authed' && user && current.current !== user.id) {
      current.current = user.id;
      void applyUserPreferences(user);
      void loadDesktops().catch((err) => console.warn('[desktops] chargement impossible', err));
      startKioskFromUrl();
      connectSocket();
    } else if (status === 'anon' && current.current) {
      current.current = undefined;
      disconnectSocket();
      useDesktop.getState().reset();
      clearDesktopSync();
      useWindows.getState().reset();
      useNotifications.getState().reset();
      useDesktopAlertsStore.getState().reset();
      useKiosk.getState().exit();
      qc.clear(); // aucune donnée du compte précédent ne doit survivre
    }
  }, [status, user, qc]);

  useEffect(() => {
    let last = 0;
    return onEvent((e) => {
      const prefs = { ...DEFAULT_PREFS, ...useAuth.getState().user?.notifications };
      if (wantsNotification(e, prefs)) { useNotifications.getState().push(e); if (prefs.sound) playAlertSound(); }
      // Changement d'état d'une instance : on rafraîchit les listes (au plus une fois toutes les 2 s).
      if (e.type.startsWith('core.job.') && Date.now() - last > 2000) { last = Date.now(); void qc.invalidateQueries({ queryKey: ['instances'] }); }
    });
  }, [qc]);

  // Sauvegarde automatique des bureaux virtuels (anti-rebond, un bureau à la fois).
  useEffect(() => startDesktopAutosave(), []);
}

export default function App() {
  const { t } = useTranslation();
  const status = useAuth((s) => s.status);
  useEffect(() => { void bootstrap(); }, []);
  useSessionEffects();
  const { mode } = useViewportMode();
  // L'état d'installation n'est demandé que tant que personne n'est connecté ; une erreur = installation existante (écran de connexion).
  const setup = useSetupStatus(status === 'anon');

  if (status === 'loading') return <div className="hud-desktop grid h-full place-items-center text-sm text-hud-muted" role="status">{t('auth.loading')}</div>;
  if (status === 'anon' && setup.isPending) return <div className="hud-desktop grid h-full place-items-center text-sm text-hud-muted" role="status">{t('auth.loading')}</div>;
  if (status === 'anon' && setup.data && !setup.data.isInitialized) return <Suspense fallback={null}><FirstRunWizard status={setup.data} /></Suspense>;
  // Retour d'un site qui demande l'identification par le portail : connecté → ticket et retour au site ; sinon l'écran de connexion habituel.
  if (status === 'authed' && window.location.pathname === '/sso') return <SsoPage />;
  return (
    <>
      {status === 'authed' ? (mode === 'pocket' ? <Suspense fallback={null}><PocketShell /></Suspense> : <Desktop />) : <LoginScreen />}
      <OfflineBanner />
    </>
  );
}
