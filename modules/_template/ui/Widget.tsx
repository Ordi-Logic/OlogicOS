import { useTranslation } from 'react-i18next';
import { StatusDot, useInstances } from '@ologicos/sdk';

export interface WidgetProps {
  /** Toujours défini (injecté par ModuleWidgetWrapper) hors `mode: 'aggregate'`. */
  instanceId?: string;
  /** Uniquement en `aggregate` (si `ui.widget.supportsAggregate`). */
  instanceIds?: string[];
  mode: 'single' | 'aggregate';
  /** Rendu dense quand le cœur affiche plusieurs instances en liste. */
  compact?: boolean;
}

/**
 * Vue compacte d'UNE instance. Le cœur gère la boucle multi-instances
 * (liste / carrousel / sélecteur) : ne la réimplémentez pas ici.
 */
export default function Widget({ instanceId, instanceIds, mode, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:template');
  const { data: instances = [] } = useInstances('template');

  if (mode === 'aggregate') {
    return (
      <div className="border border-hud-accent bg-hud-surface p-3 text-hud-primary">
        {t('widget.title')} — {t('widget.aggregate')} ({instanceIds?.length ?? 0})
      </div>
    );
  }

  const instance = instances.find((i) => i.id === instanceId);
  return (
    <div className={`border border-hud-accent bg-hud-surface text-hud-primary ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{t('widget.title')}{instance ? ` — ${instance.name}` : ''}</span>
        {instance && <StatusDot status={instance.status} label={!compact} />}
      </div>
    </div>
  );
}
