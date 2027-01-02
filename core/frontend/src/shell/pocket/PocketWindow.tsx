import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { getModuleUi, hasHelp } from '../../registry';
import { useWindows, type WinState } from '../../store/windows';
import { ModuleHelp } from '../help/ModuleHelp';
import { resolveWindow } from '../windowContent';
import { ErrorDetails } from '../../components/ErrorDetails';

const InstancesApp = lazy(() => import('../../apps/InstancesApp'));
const headerButton = 'grid h-11 w-11 place-items-center rounded-md text-hud-muted hover:text-hud-primary';

/** Fenêtre affichée en plein écran sur mobile. Masquée, elle reste montée : la saisie en cours est conservée. */
export function PocketWindow({ win, active }: { win: WinState; active: boolean }) {
  const { t } = useTranslation();
  const close = useWindows((s) => s.close);
  const [config, setConfig] = useState(false);
  const [help, setHelp] = useState(false);
  const ui = win.moduleId ? getModuleUi(win.moduleId) : undefined;
  const r = resolveWindow(win, t);
  const workspace = win.appId === 'workspace';
  return (
    <div hidden={!active} className="h-full">
      <div className="flex h-full min-h-0 flex-col" data-testid={active ? (win.moduleId ? 'pocket-module-fullscreen' : 'pocket-app-fullscreen') : undefined}>
        <div className="flex shrink-0 items-center gap-2 border-b border-hud-border px-2">
          <button className="inline-flex min-h-12 items-center gap-1 rounded-md px-2 text-sm text-hud-primary" data-testid={active ? 'pocket-back' : undefined} onClick={() => close(win.id)}>{t('pocket.back')}</button>
          <span className="min-w-0 flex-1 truncate text-center text-sm font-semibold">{r?.title ?? win.title ?? win.moduleId ?? win.appId}</span>
          {ui && hasHelp(ui) && (
            <button className={headerButton} aria-pressed={help} aria-label={t('moduleHelp.open')} data-testid={active ? 'pocket-help' : undefined} onClick={() => setHelp((v) => !v)}><Icon name="help" size={18} /></button>
          )}
          {workspace && <button className={headerButton} aria-pressed={config} aria-label={t('pocket.modules.config')} onClick={() => setConfig((v) => !v)}><Icon name="sliders" size={18} /></button>}
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {ui && help && <ModuleHelp ui={ui} onClose={() => setHelp(false)} className="absolute inset-0" />}
          <div className="pocket-content min-h-0 flex-1 overflow-auto">
            <ErrorBoundary resetKey={`${win.id}:${config}`} moduleId={win.moduleId} fallback={(err) => <div role="alert" className="p-4 text-sm text-hud-danger">{t('widgets.loadError')}<ErrorDetails error={err} /></div>}>
              <Suspense fallback={<p className="p-4 text-sm text-hud-muted">{t('common.loading')}</p>}>
                {/* La configuration recouvre le module sans le démonter. */}
                {config && win.moduleId && <InstancesApp initialModuleId={win.moduleId} />}
                <div hidden={config} className="h-full">{r ? r.content : <p className="p-4 text-sm text-hud-muted">{t('pocket.modules.noWorkspace')}</p>}</div>
              </Suspense>
            </ErrorBoundary>
          </div>
        </div>
      </div>
    </div>
  );
}
