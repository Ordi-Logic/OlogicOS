import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from '../../../components/ErrorBoundary';
import { useModules } from '../../../sdk/data';
import { getModuleUi } from '../../../registry';
import { chatModule } from '../model';

/** Onglet « Co-Pilote IA » : plein écran sur le Workspace du module qui déclare `ui.pocket.chat` (aucun import en dur). */
export function AssistantTab() {
  const { t } = useTranslation();
  const { data: modules = [], isSuccess } = useModules();
  const mod = chatModule(modules);
  const W = mod ? getModuleUi(mod.id)?.Workspace : undefined;
  if (!W || !mod) return isSuccess ? <p className="p-4 text-sm text-hud-muted" data-testid="pocket-assistant-none">{t('pocket.assistant.none')}</p> : null;
  return (
    <div className="pocket-content h-full min-h-0" data-testid="pocket-assistant">
      <ErrorBoundary resetKey={mod.id} fallback={(err) => <p role="alert" className="p-4 text-sm text-hud-danger">{t('widgets.loadError')} {err.message}</p>}>
        <Suspense fallback={<p className="p-4 text-sm text-hud-muted">{t('common.loading')}</p>}><W /></Suspense>
      </ErrorBoundary>
    </div>
  );
}
