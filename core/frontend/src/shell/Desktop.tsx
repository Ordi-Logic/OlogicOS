import type { TFunction } from 'i18next';
import type { CSSProperties, ReactNode } from 'react';
import { lazy, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Window } from './Window';
import { TopBar } from './TopBar';
import { Dock } from './Dock';
import { Toasts } from './Toasts';
import { SupportButton } from './SupportButton';
import { WidgetGrid } from './WidgetGrid';
import { coreApp } from '../apps';
const InstancesApp = lazy(() => import('../apps/InstancesApp'));
import { getModuleUi } from '../registry';
import { tm } from '../i18n';
import { useWindows, type WinState } from '../store/windows';
import { useDesktop } from '../store/desktop';
import { useKiosk } from '../store/kiosk';
import { useAuth } from '../auth/session';
import { KioskOverlay } from './kiosk/KioskOverlay';
import { useDesktopShortcuts } from './useDesktopShortcuts';
import { useDesktopAlertsFeed } from './widgets/useDesktopAlerts';

function resolve(win: WinState, t: TFunction): { title: string; icon: string; content: ReactNode } | null {
  if (win.appId === 'settings' && win.moduleId) {
    const ui = getModuleUi(win.moduleId);
    if (!ui) return null;
    return { title: t('windows.settingsTitle', { module: tm(win.moduleId, ui.manifest.name, win.moduleId) }), icon: 'sliders', content: <InstancesApp initialModuleId={win.moduleId} /> };
  }
  if (win.appId === 'workspace' && win.moduleId) {
    const ui = getModuleUi(win.moduleId);
    if (!ui?.Workspace) return null;
    const W = ui.Workspace;
    return { title: tm(win.moduleId, ui.manifest.name, win.moduleId), icon: ui.manifest.icon ?? 'box', content: <W initialInstanceId={win.instanceId} /> };
  }
  const app = coreApp(win.appId);
  if (!app) return null;
  const C = app.Component;
  return { title: t(`apps.${app.id}`), icon: app.icon, content: <C /> };
}

export function Desktop() {
  const { t } = useTranslation();
  const windows = useWindows((s) => s.windows);
  const desktops = useDesktop((s) => s.desktops);
  const activeId = useDesktop((s) => s.activeId);
  const accent = desktops.find((d) => d.id === activeId)?.accentThemeOverride ?? undefined;
  const kioskActive = useKiosk((s) => s.active);
  const chromeVisible = useKiosk((s) => s.chromeVisible);
  // Kiosque verrouillé : seul le tableau de bord reste affiché (fenêtres masquées mais montées, pas de Dock).
  const kioskLocked = useAuth((s) => s.lock === 'kiosk');
  useDesktopShortcuts();
  useDesktopAlertsFeed();

  // Sens du glissement entre bureaux : vers la droite si le nouveau bureau est après l'ancien.
  const idx = desktops.findIndex((d) => d.id === activeId);
  const prevIdx = useRef(idx);
  const dir = idx >= prevIdx.current ? 1 : -1;
  useEffect(() => { prevIdx.current = idx; }, [idx]);

  return (
    <div className="hud-desktop fixed inset-0 overflow-hidden" data-testid="desktop" data-accent={accent} data-kiosk={kioskActive || undefined} role="application" aria-label={t('shell.desktop')}>
      {/* Une seule grille montée (celle du bureau actif) ; les fenêtres, elles, restent montées (terminaux, flux) et sont masquées. */}
      <div key={activeId ?? 'none'} className="hud-slide h-full" style={{ '--hud-slide-dir': dir } as CSSProperties} data-testid="desktop-grid">
        <WidgetGrid />
      </div>
      {/* Couche des fenêtres : transparente aux clics sauf sur les fenêtres elles-mêmes. */}
      <div className={`pointer-events-none absolute inset-x-0 bottom-0 z-[5000] ${kioskActive ? 'top-9' : 'top-11'} ${kioskLocked ? 'invisible' : ''}`}>
        {windows.map((w) => {
          const r = resolve(w, t);
          return r ? <Window key={w.id} win={w} title={r.title} icon={r.icon}>{r.content}</Window> : null;
        })}
      </div>
      {kioskActive ? <KioskOverlay /> : <TopBar />}
      {(!kioskActive || (chromeVisible && !kioskLocked)) && <Dock />}
      {!kioskActive && <SupportButton />}
      <Toasts />
    </div>
  );
}
