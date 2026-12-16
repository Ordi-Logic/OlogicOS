import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { coreApp } from '../../apps';
import { isOnDesktop, useWindows } from '../../store/windows';
import { useDesktop } from '../../store/desktop';
import { useDock } from '../../store/dock';
import { AppLauncherMenu } from './AppLauncherMenu';
import { TaskbarItem, groupWindows } from './TaskbarItem';

const launcherBtn = 'relative grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-transparent transition hover:-translate-y-1 hover:border-hud-accent hover:bg-hud-accent/15';

/** Barre des tâches : lanceurs fixes · séparateur · fenêtres ouvertes ou réduites (une icône par module/application). */
export function Dock() {
  const { t } = useTranslation();
  const allWindows = useWindows((s) => s.windows);
  const activeDesktop = useDesktop((s) => s.activeId);
  // Barre des tâches : seulement les fenêtres du bureau affiché (et celles épinglées sur tous les bureaux).
  const windows = useMemo(() => allWindows.filter((w) => isOnDesktop(w, activeDesktop)), [allWindows, activeDesktop]);
  const { open, toggleShowDesktop } = useWindows();
  const collapsed = useDock((s) => s.collapsed);
  const toggleDock = useDock((s) => s.toggle);
  const [launcher, setLauncher] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const groups = useMemo(() => groupWindows(windows), [windows]);
  const allHidden = windows.length > 0 && windows.every((w) => w.minimized);

  const openModules = () => {
    const a = coreApp('instances');
    open({ appId: 'instances', w: a?.w, h: a?.h });
  };

  if (collapsed) {
    return (
      <nav aria-label={t('shell.dock')} className="pointer-events-none fixed inset-x-0 bottom-0 z-[7000] flex justify-center">
        <button className="hud-glass-strong pointer-events-auto grid h-5 w-16 place-items-center rounded-t-lg border border-b-0 border-hud-border text-hud-primary shadow-hud-glow transition hover:border-hud-accent"
          aria-label={t('shell.dockExpand')} title={t('shell.dockExpand')} data-testid="dock-toggle" onClick={toggleDock}>
          <Icon name="chevronUp" size={14} />
        </button>
      </nav>
    );
  }

  return (
    <nav aria-label={t('shell.dock')} className="pointer-events-none fixed inset-x-0 bottom-3 z-[7000] flex justify-center px-3">
      {/* Hors de la barre : le panneau est centré sur l’écran (la barre, elle, change de largeur). */}
      <AppLauncherMenu open={launcher} onClose={() => setLauncher(false)} triggerRef={launcherRef} />
      <div className="pointer-events-auto relative isolate flex max-w-full items-end gap-1.5 rounded-2xl border border-hud-border px-2.5 py-2 shadow-hud-glow">
        {/* Verre sur une couche enfant : sur la barre, il déplacerait le menu `fixed` des fenêtres groupées. */}
        <div aria-hidden="true" className="hud-glass-strong absolute inset-0 -z-10 rounded-2xl" />
        <ul className="flex shrink-0 items-end gap-1.5" aria-label={t('shell.launchers')}>
          <li>
            <button ref={launcherRef} className={`${launcherBtn} ${launcher ? 'border-hud-accent/70 bg-hud-accent/20' : ''}`} aria-haspopup="dialog" aria-expanded={launcher}
              aria-label={t('shell.launcher')} title={t('shell.launcher')} data-testid="dock-launcher" onClick={() => setLauncher((v) => !v)}>
              <Icon name="grid" size={22} className="text-hud-primary" />
            </button>
          </li>
          <li>
            <button className={launcherBtn} aria-label={t('shell.modulesManager')} title={t('shell.modulesManager')} data-testid="dock-modules" onClick={openModules}>
              <Icon name="layers" size={22} className="text-hud-primary" />
            </button>
          </li>
          <li>
            <button className={`${launcherBtn} ${allHidden ? 'bg-hud-accent/10' : ''}`} aria-pressed={allHidden} aria-label={allHidden ? t('shell.restoreWindows') : t('shell.showDesktop')}
              title={allHidden ? t('shell.restoreWindows') : t('shell.showDesktop')} data-testid="dock-show-desktop" onClick={toggleShowDesktop}>
              <Icon name="square" size={20} className="text-hud-primary" />
            </button>
          </li>
        </ul>
        <div role="separator" aria-orientation="vertical" data-testid="dock-separator" className="mx-1 h-9 w-px shrink-0 self-center bg-hud-accent/30 shadow-hud-glow" />
        <ul aria-label={t('shell.taskbar')} data-testid="dock-taskbar" className="hud-scroll-x flex min-w-0 items-end gap-1.5 overflow-x-auto overflow-y-visible px-0.5 pb-1">
          {groups.map((g) => <TaskbarItem key={g.key} group={g} />)}
        </ul>
        <button className="absolute -top-3 left-1/2 grid h-4 w-12 -translate-x-1/2 place-items-center rounded-full border border-hud-border bg-hud-surface text-hud-muted transition hover:border-hud-accent hover:text-hud-primary"
          aria-label={t('shell.dockCollapse')} title={t('shell.dockCollapse')} data-testid="dock-toggle" onClick={toggleDock}>
          <Icon name="chevronDown" size={12} />
        </button>
      </div>
    </nav>
  );
}
