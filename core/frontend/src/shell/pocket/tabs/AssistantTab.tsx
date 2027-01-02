import { Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from '../../../components/ErrorBoundary';
import { useModules } from '../../../sdk/data';
import { getModuleUi, hasHelp } from '../../../registry';
import { Icon } from '../../../components/Icon';
import { ModuleHelp } from '../../help/ModuleHelp';
import { chatModule } from '../model';
import { ErrorDetails } from '../../../components/ErrorDetails';

/** Onglet « Co-Pilote IA » : plein écran sur le Workspace du module qui déclare `ui.pocket.chat` (aucun import en dur). */
export function AssistantTab() {
  const { t } = useTranslation();
  const { data: modules = [], isSuccess } = useModules();
  const [help, setHelp] = useState(false);
  const mod = chatModule(modules);
  const ui = mod ? getModuleUi(mod.id) : undefined;
  const W = ui?.Workspace;
  if (!W || !mod) return isSuccess ? <p className="p-4 text-sm text-hud-muted" data-testid="pocket-assistant-none">{t('pocket.assistant.none')}</p> : null;
  return (
    <div className="relative flex h-full min-h-0 flex-col" data-testid="pocket-assistant">
      {ui && hasHelp(ui) && (
        <div className="flex shrink-0 justify-end border-b border-hud-border px-2">
          <button className="grid h-11 w-11 place-items-center rounded-md text-hud-muted hover:text-hud-primary" aria-pressed={help} aria-label={t('moduleHelp.open')} data-testid="pocket-help" onClick={() => setHelp((v) => !v)}><Icon name="help" size={18} /></button>
        </div>
      )}
      <div className="pocket-content min-h-0 flex-1">
        <ErrorBoundary resetKey={mod.id} moduleId={mod.id} fallback={(err) => <div role="alert" className="p-4 text-sm text-hud-danger">{t('widgets.loadError')}<ErrorDetails error={err} /></div>}>
          <Suspense fallback={<p className="p-4 text-sm text-hud-muted">{t('common.loading')}</p>}><W /></Suspense>
        </ErrorBoundary>
      </div>
      {ui && help && <ModuleHelp ui={ui} onClose={() => setHelp(false)} className="absolute inset-x-0 bottom-0 top-11" />}
    </div>
  );
}
