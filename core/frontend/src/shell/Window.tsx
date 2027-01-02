import { Suspense, useState, type ReactNode } from 'react';
import { useDock, DOCK_RESERVED } from '../store/dock';
import { Rnd } from 'react-rnd';
import { useTranslation } from 'react-i18next';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/ui';
import { StaleIndicator, StaleZone } from '../components/StaleZone';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { WindowActivityContext } from '../sdk/activity';
import { MIN_H, MIN_W, isOnDesktop, topWindowId, useWindows, type WinState } from '../store/windows';
import { useDesktop } from '../store/desktop';
import { useKiosk } from '../store/kiosk';
import { Popover } from './Popover';
import { ModuleHelp } from './help/ModuleHelp';
import { getModuleUi, hasHelp } from '../registry';
import { ErrorDetails } from '../components/ErrorDetails';

/** En dessous de cette largeur, l'aide recouvre le module au lieu de le partager. */
const HELP_OVERLAY_BELOW = 560;

interface Props { win: WinState; title: string; icon: string; children: ReactNode }

/** Fenêtre déplaçable/redimensionnable. Le contenu est isolé : une erreur dans un module n'affecte pas le shell. */
export function Window({ win, title, icon, children }: Props) {
  const { t } = useTranslation();
  const { focus, close, minimize, toggleMaximize, move, resize, windows, toggleSticky, moveToDesktop } = useWindows();
  const desktops = useDesktop((s) => s.desktops);
  const activeDesktop = useDesktop((s) => s.activeId);
  const [moveMenu, setMoveMenu] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpUi = win.moduleId && hasHelp(getModuleUi(win.moduleId)) ? getModuleUi(win.moduleId) : undefined;
  // Mode Kiosque : barre de titre masquée, sauf quelques secondes après un mouvement de la souris.
  const hideHeader = useKiosk((s) => s.active && !s.chromeVisible);
  const here = isOnDesktop(win, activeDesktop);
  const isTop = here && topWindowId(windows, activeDesktop) === win.id;
  const targets = desktops.filter((d) => d.id !== win.desktopId);
  const max = win.maximized;
  const dockCollapsed = useDock((s) => s.collapsed);

  return (
    <Rnd
      size={max ? { width: '100%', height: dockCollapsed ? '100%' : `calc(100% - ${DOCK_RESERVED})` } : { width: win.w, height: win.h }}
      position={max ? { x: 0, y: 0 } : { x: win.x, y: win.y }}
      minWidth={MIN_W} minHeight={MIN_H} bounds="parent"
      dragHandleClassName="win-drag" cancel=".win-nodrag"
      disableDragging={max} enableResizing={!max}
      onDragStart={() => focus(win.id)}
      onDragStop={(_e, d) => move(win.id, d.x, d.y)}
      onResizeStop={(_e, _dir, ref, _delta, pos) => resize(win.id, ref.offsetWidth, ref.offsetHeight, pos.x, pos.y)}
      onMouseDown={() => focus(win.id)}
      style={{ zIndex: win.z, display: win.minimized || !here ? 'none' : 'block', pointerEvents: 'auto' }}
      data-testid={`window-${win.appId}`} data-module={win.moduleId}
    >
      <StaleZone>
      <div
        role="dialog" aria-label={title} data-focused={isTop}
        className={`hud-glass-strong hud-corners animate-hud-in flex h-full w-full flex-col overflow-hidden rounded-lg border shadow-hud-window ${isTop ? 'border-hud-accent shadow-hud-glow' : 'border-hud-border'}`}
      >
        <header className={`win-drag ${hideHeader ? 'hidden' : 'flex'} h-9 shrink-0 cursor-grab select-none items-center gap-2 border-b border-hud-border px-3 active:cursor-grabbing`} onDoubleClick={() => toggleMaximize(win.id)}
          onContextMenu={(e) => { if (desktops.length > 1 && !win.sticky) { e.preventDefault(); setMoveMenu(true); } }}>
          <Icon name={icon} size={15} className="text-hud-primary" />
          <h2 className="flex-1 truncate text-sm font-medium tracking-wide">{title}</h2>
          <StaleIndicator />
          <div className="win-nodrag flex items-center" role="group" aria-label={t('shell.windowControls')}>
            {helpUi && (
              <IconButton icon="help" label={t('moduleHelp.open')} aria-pressed={helpOpen} data-testid="win-help"
                onClick={() => setHelpOpen((v) => !v)} className={helpOpen ? '!bg-hud-accent/25 !text-hud-primary' : ''} />
            )}
            <IconButton icon="pin" label={win.sticky ? t('desktops.unpin') : t('desktops.pin')} aria-pressed={win.sticky} data-testid="win-sticky"
              onClick={() => toggleSticky(win.id)} className={win.sticky ? '!bg-hud-accent/25 !text-hud-primary' : ''} />
            {desktops.length > 1 && !win.sticky && (
              <div className="relative">
                <IconButton icon="more" label={t('desktops.moveWindow')} aria-haspopup="menu" aria-expanded={moveMenu} data-testid="win-move" onClick={() => setMoveMenu((v) => !v)} />
                <Popover open={moveMenu} onClose={() => setMoveMenu(false)} className="w-52">
                  <p className="hud-label px-2 pb-1">{t('desktops.moveTo')}</p>
                  <ul role="menu" className="max-h-44 overflow-auto">
                    {targets.map((d) => (
                      <li key={d.id} role="none">
                        <button role="menuitem" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-hud-accent/15" data-testid={`win-move-${d.id}`}
                          onClick={() => { moveToDesktop(win.id, d.id); setMoveMenu(false); }}>
                          <Icon name={d.icon} size={14} className="text-hud-primary" /><span className="truncate">{d.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Popover>
              </div>
            )}
            <IconButton icon="minus" label={t('common.minimize')} onClick={() => minimize(win.id)} />
            <IconButton icon={max ? 'restore' : 'square'} label={max ? t('common.restore') : t('common.maximize')} onClick={() => toggleMaximize(win.id)} />
            <IconButton icon="x" label={t('common.close')} onClick={() => close(win.id)} className="hover:!bg-hud-danger/30 hover:!text-hud-danger" />
          </div>
        </header>
        <div className="win-nodrag relative flex min-h-0 flex-1">
          <div className="min-h-0 min-w-0 flex-1 overflow-auto">
            <ErrorBoundary resetKey={win.id} moduleId={win.moduleId} fallback={(err, reset) => (
              <div role="alert" className="grid h-full place-items-center p-6 text-center text-sm">
                <div><p className="text-hud-danger">{t('common.error')}</p><ErrorDetails error={err} />
                  <button className="mt-3 underline" onClick={reset}>{t('common.retry')}</button></div>
              </div>
            )}>
              <WindowActivityContext.Provider value={!win.minimized && here}>
                <Suspense fallback={<p className="p-4 text-sm text-hud-muted">{t('common.loading')}</p>}>{children}</Suspense>
              </WindowActivityContext.Provider>
            </ErrorBoundary>
          </div>
          {helpUi && helpOpen && (
            <ModuleHelp ui={helpUi} onClose={() => setHelpOpen(false)}
              className={!max && win.w < HELP_OVERLAY_BELOW ? 'absolute inset-0' : 'w-2/5 max-w-md shrink-0 border-l'} />
          )}
        </div>
      </div>
      </StaleZone>
    </Rnd>
  );
}
