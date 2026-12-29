import type { TFunction } from 'i18next';
import { lazy, type ReactNode } from 'react';
import { coreApp } from '../apps';
import { getModuleUi } from '../registry';
import { tm } from '../i18n';
import type { WinState } from '../store/windows';

const InstancesApp = lazy(() => import('../apps/InstancesApp'));

/** Titre, icône et contenu d'une fenêtre : partagé par le bureau (fenêtres) et la vue Pocket (plein écran). */
export function resolveWindow(win: WinState, t: TFunction): { title: string; icon: string; content: ReactNode } | null {
  if (win.appId === 'settings' && win.moduleId) {
    const ui = getModuleUi(win.moduleId);
    if (!ui) return null;
    return { title: t('windows.settingsTitle', { module: tm(win.moduleId, ui.manifest.name, win.moduleId) }), icon: 'sliders', content: <InstancesApp initialModuleId={win.moduleId} /> };
  }
  if (win.appId === 'workspace' && win.moduleId) {
    const ui = getModuleUi(win.moduleId);
    if (!ui?.Workspace) return null;
    const W = ui.Workspace;
    return { title: tm(win.moduleId, ui.manifest.name, win.moduleId), icon: ui.manifest.icon ?? 'box', content: <W initialInstanceId={win.instanceId} initialRef={win.ref} /> };
  }
  const app = coreApp(win.appId);
  if (!app) return null;
  const C = app.Component;
  return { title: t(`apps.${app.id}`), icon: app.icon, content: <C /> };
}
