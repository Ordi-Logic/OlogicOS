import { useEffect, useState } from 'react';
import { useDesktopAlertsFeed } from '../widgets/useDesktopAlerts';
import { useUpdaterSocket } from '../../store/updater';
import { topWindowId, useWindows } from '../../store/windows';
import { useModules } from '../../sdk/data';
import { useDesktop } from '../../store/desktop';
import { Toasts } from '../Toasts';
import { BottomTabBar } from './BottomTabBar';
import { PocketContext } from './context';
import { PocketHeader } from './PocketHeader';
import { PocketWindow } from './PocketWindow';
import { useBackLayer } from './useBackLayer';
import { chatModule, type PocketTab } from './model';
import { usePocketHealth } from './usePocketData';
import { AssistantTab } from './tabs/AssistantTab';
import { ModulesTab } from './tabs/ModulesTab';
import { PocketHome } from './tabs/PocketHome';
import { SystemTab } from './tabs/SystemTab';

/**
 * Shell tactile (< 768 px, téléphone ou mode forcé) : en-tête compact, contenu plein écran, 4 onglets fixes en bas.
 * Les fenêtres (`useWindows`, ouvertes depuis un widget, un module ou le shell) s'affichent en plein écran par-dessus
 * l'onglet courant ; changer d'onglet les masque sans les démonter.
 */
export function PocketShell() {
  const [tab, setTab] = useState<PocketTab>('urgence');
  useDesktopAlertsFeed();
  useUpdaterSocket();
  const { count } = usePocketHealth();
  const accent = useDesktop((s) => s.desktops.find((d) => d.id === s.activeId)?.accentThemeOverride ?? undefined);
  const windows = useWindows((s) => s.windows);
  const z = useWindows((s) => s.z);
  const close = useWindows((s) => s.close);
  const { data: modules = [] } = useModules();
  // Toute (ré)ouverture fait avancer `z` : les fenêtres masquées par un changement d'onglet réapparaissent alors.
  const [hiddenAt, setHiddenAt] = useState<number | null>(null);
  const top = windows.find((w) => w.id === topWindowId(windows));
  const chatId = chatModule(modules)?.id;
  // Le module de conversation a son onglet : sa fenêtre y renvoie (l'onglet, toujours monté, a reçu la demande).
  const chatWindow = top && top.appId === 'workspace' && top.moduleId === chatId ? top.id : null;
  useEffect(() => {
    if (!chatWindow) return;
    setTab('assistant');
    setHiddenAt(useWindows.getState().z);
    useWindows.setState((s) => ({ windows: s.windows.filter((w) => w.id !== chatWindow) }));
  }, [chatWindow]);
  const active = top && !chatWindow && hiddenAt !== z ? top : undefined;
  useBackLayer(!!active, 2, () => { if (active) close(active.id); });
  const show = (next: PocketTab) => { setTab(next); setHiddenAt(z); };

  return (
    <PocketContext.Provider value>
      <div className="hud-desktop pocket-root fixed inset-0 flex flex-col overflow-hidden" data-testid="pocket-shell" data-accent={accent} role="application">
        <PocketHeader onHealthClick={() => show('urgence')} />
        <main className="pocket-main min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-tab={tab}>
          <div hidden={!!active} className="h-full">
            {/* Un seul onglet monté à la fois, sauf l'assistant dont le flux de conversation survit au changement d'onglet. */}
            {tab === 'urgence' && <PocketHome />}
            {tab === 'modules' && <ModulesTab />}
            {tab === 'system' && <SystemTab />}
            <div hidden={tab !== 'assistant'} className="h-full"><AssistantTab /></div>
          </div>
          {windows.filter((w) => w.id !== chatWindow).map((w) => <PocketWindow key={w.id} win={w} active={active?.id === w.id} />)}
        </main>
        <BottomTabBar tab={tab} onChange={show} badge={count} />
        <Toasts />
      </div>
    </PocketContext.Provider>
  );
}
