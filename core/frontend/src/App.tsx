import { Suspense, lazy, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { bootstrap, useAuth } from './auth/session';
import { LoginScreen } from './auth/LoginScreen';
import { SsoPage } from './auth/SsoPage';
import { AuthorizePage, takeAuthorize } from './auth/AuthorizePage';
import { ResetPasswordPage } from './auth/ResetPasswordPage';
import { useSetupStatus } from './setup/api';
import { getModuleUi } from './registry';
import { OfflineBanner } from './pwa/OfflineBanner';
import { UpdateBanner } from './pwa/UpdateBanner';
import { MasterBanner } from './shell/MasterBanner';
import { useViewportMode } from './hooks/useViewportMode';
import { applyUserPreferences } from './shell/preferences';
import { connectSocket, disconnectSocket, onEvent } from './sdk/socket';
import { useDesktop } from './store/desktop';
import { clearDesktopSync, loadDesktops, startDesktopAutosave } from './store/desktopSync';
import { useNotifications, wantsNotification, playAlertSound, DEFAULT_PREFS } from './store/notifications';
import { useDesktopAlertsStore } from './store/desktopAlerts';
import { parseKioskParams, useKiosk } from './store/kiosk';
import { startKiosk, useLockSync } from './auth/lock';
import { useIdleLock } from './auth/useIdleLock';
import { LockScreen } from './auth/LockScreen';
import { useWindows } from './store/windows';
import { syncPush } from './pwa/push';

// Chargés à la demande : l'assistant ne sert qu'une fois, et un appareil n'affiche qu'un des deux shells.
const Desktop = lazy(() => import('./shell/Desktop').then((m) => ({ default: m.Desktop })));
const PocketShell = lazy(() => import('./shell/pocket/PocketShell').then((m) => ({ default: m.PocketShell })));
const FirstRunWizard = lazy(() => import('./setup/FirstRunWizard').then((m) => ({ default: m.FirstRunWizard })));

/** `?kiosk=true&cycle=true&interval=20` : lance le mode Kiosque au démarrage, puis retire les paramètres de l'URL. */
function startKioskFromUrl() {
  const params = parseKioskParams(window.location.search);
  if (!params) return;
  void startKiosk(params);
  const url = new URL(window.location.href);
  for (const k of ['kiosk', 'cycle', 'interval']) url.searchParams.delete(k);
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

const openEvents = () => { useWindows.getState().open({ appId: 'events', w: 820, h: 480 }); };

/** Élément d'un module visé par une notification d'action. */
function openRef(moduleId: string, ref: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(ref) || !getModuleUi(moduleId)?.Workspace) return;
  useWindows.getState().open({ appId: 'workspace', moduleId, ref });
}

/** `?open=events` ou `?open=<module>&ref=<élément>` (notification touchée quand l'application était fermée) : ouvre, puis nettoie l'URL. */
function openFromUrl() {
  const url = new URL(window.location.href);
  const target = url.searchParams.get('open');
  if (!target) return;
  const ref = url.searchParams.get('ref');
  if (target === 'events') openEvents();
  else if (ref) openRef(target, ref);
  else return;
  url.searchParams.delete('open');
  url.searchParams.delete('ref');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

/** Cycle de vie de la session : hydratation au login, temps réel, persistance de la disposition, nettoyage au logout. */
function useSessionEffects() {
  const status = useAuth((s) => s.status);
  const user = useAuth((s) => s.user);
  // Écran verrouillé dès le chargement : rien n'est demandé au serveur avant le déverrouillage.
  const screenLocked = useAuth((s) => s.lock === 'screen');
  const qc = useQueryClient();
  const current = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (status === 'authed' && user && !screenLocked && current.current !== user.id) {
      current.current = user.id;
      void applyUserPreferences(user);
      // Après les bureaux : la fenêtre se rattache au bureau actif.
      void loadDesktops().catch((err) => console.warn('[desktops] chargement impossible', err)).finally(openFromUrl);
      void syncPush(user.id).catch((err) => console.warn('[push] synchronisation impossible', err));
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
  }, [status, user, screenLocked, qc]);

  useEffect(() => {
    let last = 0;
    return onEvent((e) => {
      const prefs = { ...DEFAULT_PREFS, ...useAuth.getState().user?.notifications };
      if (wantsNotification(e, prefs)) { useNotifications.getState().push(e); if (prefs.sound) playAlertSound(); }
      // Changement d'état d'une instance : on rafraîchit les listes (au plus une fois toutes les 2 s).
      if (e.type.startsWith('core.job.') && Date.now() - last > 2000) { last = Date.now(); void qc.invalidateQueries({ queryKey: ['instances'] }); }
    });
  }, [qc]);

  // Notification touchée alors que l'application est ouverte.
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const onMessage = (e: MessageEvent) => {
      if (useAuth.getState().status !== 'authed') return;
      if (e.data?.type === 'ologicos:open-events') openEvents();
      else if (e.data?.type === 'ologicos:open-ref') openRef(String(e.data.moduleId), String(e.data.ref));
    };
    sw.addEventListener('message', onMessage);
    sw.startMessages?.();
    return () => sw.removeEventListener('message', onMessage);
  }, []);

  // Sauvegarde automatique des bureaux virtuels (anti-rebond, un bureau à la fois).
  useEffect(() => startDesktopAutosave(), []);
}

export default function App() {
  const { t } = useTranslation();
  const status = useAuth((s) => s.status);
  useEffect(() => { void bootstrap(); }, []);
  useSessionEffects();
  const { mode } = useViewportMode();
  useLockSync();
  useIdleLock(mode === 'pocket');
  const lock = useAuth((s) => s.lock);
  const askUnlock = useAuth((s) => s.askUnlock);
  // Le bureau reste monté sous le verrou (terminaux, fenêtres) ; il n'est pas monté si la page se charge verrouillée.
  const opened = useRef(false);
  if (status !== 'authed') opened.current = false;
  else if (!lock) opened.current = true;
  // Plein écran opaque ; en Kiosque sur mobile (pas de mur d'écrans), même écran.
  const hidden = status === 'authed' && (lock === 'screen' || (lock === 'kiosk' && mode === 'pocket'));
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => { shellRef.current?.toggleAttribute('inert', hidden); }, [hidden]);
  // L'état d'installation n'est demandé que tant que personne n'est connecté ; une erreur = installation existante (écran de connexion).
  const setup = useSetupStatus(status === 'anon');

  // Lien de réinitialisation de mot de passe : accessible avec ou sans session.
  if (window.location.pathname === '/reset-password') return <ResetPasswordPage />;

  if (status === 'loading') return <div className="hud-desktop grid h-full place-items-center text-sm text-hud-muted" role="status">{t('auth.loading')}</div>;
  if (status === 'anon' && setup.isPending) return <div className="hud-desktop grid h-full place-items-center text-sm text-hud-muted" role="status">{t('auth.loading')}</div>;
  if (status === 'anon' && setup.data && !setup.data.isInitialized) return <Suspense fallback={null}><FirstRunWizard status={setup.data} /></Suspense>;
  // Retour d'un site qui demande l'identification par le portail : connecté → ticket et retour au site ; sinon l'écran de connexion habituel.
  if (status === 'authed' && window.location.pathname === '/sso') return <SsoPage />;
  // Application tierce en attente (SSO). Session verrouillée : d'abord le déverrouillage habituel.
  if (status === 'authed' && !lock && window.location.pathname === '/authorize') return <AuthorizePage />;
  const resume = status === 'authed' && window.location.pathname === '/' ? takeAuthorize() : null;
  if (resume) { window.location.replace(resume); return null; }
  return (
    <>
      {status === 'authed' ? (
        <div ref={shellRef} className={hidden ? 'invisible' : 'contents'}>
          {(opened.current || lock === 'kiosk') && <Suspense fallback={null}>{mode === 'pocket' ? <PocketShell /> : <Desktop />}</Suspense>}
        </div>
      ) : <LoginScreen />}
      {hidden && <LockScreen />}
      {!hidden && lock === 'kiosk' && askUnlock && <LockScreen onCancel={() => useAuth.setState({ askUnlock: false })} />}
      <MasterBanner />
      <OfflineBanner />
      <UpdateBanner />
    </>
  );
}
