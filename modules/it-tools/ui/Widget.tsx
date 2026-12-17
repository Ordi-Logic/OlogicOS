import { useTranslation } from 'react-i18next';
import { Button, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { useFavorites } from './favorites';
import { TOOLS } from './registry';

export default function Widget({ instanceId, compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:it-tools');
  const open = useOpenWorkspace();
  const favorites = useFavorites();
  const shown = TOOLS.filter((x) => favorites.includes(x.id));
  const launch = (prompt?: string) => open('it-tools', { instanceId, prompt, w: 1100, h: 720 });
  return (
    <div className={`flex h-full flex-col gap-2 ${compact ? 'p-2' : 'p-3'} text-hud-text`} data-testid="it-widget">
      {shown.length ? (
        <ul className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1.5 overflow-y-auto">
          {shown.map((x) => (
            <li key={x.id}>
              <button type="button" onClick={() => launch(x.id)} data-testid={`it-shortcut-${x.id}`}
                className="h-full w-full rounded-md border border-hud-border bg-hud-bg/40 px-2 py-2 text-left text-xs transition hover:border-hud-accent hover:text-hud-primary">
                {t(`tools.${x.id}.name`)}
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="flex-1 text-xs text-hud-muted">{t('widget.empty')}</p>}
      <Button onClick={() => launch()}>{t('widget.open')}</Button>
    </div>
  );
}
