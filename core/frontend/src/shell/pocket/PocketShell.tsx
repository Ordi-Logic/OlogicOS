import { useState } from 'react';
import { useDesktopAlertsFeed } from '../widgets/useDesktopAlerts';
import { useUpdaterSocket } from '../../store/updater';
import { Toasts } from '../Toasts';
import { BottomTabBar } from './BottomTabBar';
import { PocketContext } from './context';
import { PocketHeader } from './PocketHeader';
import type { PocketTab } from './model';
import { usePocketHealth } from './usePocketData';
import { AssistantTab } from './tabs/AssistantTab';
import { ModulesTab } from './tabs/ModulesTab';
import { PocketHome } from './tabs/PocketHome';
import { SystemTab } from './tabs/SystemTab';

/** Shell tactile (< 768 px ou mode forcé) : en-tête compact, contenu plein écran, 4 onglets fixes en bas. */
export function PocketShell() {
  const [tab, setTab] = useState<PocketTab>('urgence');
  useDesktopAlertsFeed();
  useUpdaterSocket();
  const { count } = usePocketHealth();
  return (
    <PocketContext.Provider value>
      <div className="hud-desktop pocket-root fixed inset-0 flex flex-col overflow-hidden" data-testid="pocket-shell" role="application">
        <PocketHeader onHealthClick={() => setTab('urgence')} />
        <main className="pocket-main min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-tab={tab}>
          {/* Un seul onglet monté à la fois, sauf l'assistant dont le flux de conversation survit au changement d'onglet. */}
          {tab === 'urgence' && <PocketHome />}
          {tab === 'modules' && <ModulesTab />}
          {tab === 'system' && <SystemTab />}
          <div hidden={tab !== 'assistant'} className="h-full"><AssistantTab /></div>
        </main>
        <BottomTabBar tab={tab} onChange={setTab} badge={count} />
        <Toasts />
      </div>
    </PocketContext.Provider>
  );
}
