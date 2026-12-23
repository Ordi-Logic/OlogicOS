import { useTranslation } from 'react-i18next';
import { Button, useAuthRole, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE_ID, useCatalog } from './api';

export default function Widget({ compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:module-catalog');
  const admin = useAuthRole(['admin']);
  const open = useOpenWorkspace();
  const { data, isError } = useCatalog(admin);
  if (!admin) return <p className="p-3 text-sm text-hud-muted">{t('adminOnly')}</p>;
  const updates = data?.modules.filter((m) => m.updateAvailable).length ?? 0;
  return (
    <div className={`flex flex-col gap-2 text-hud-text ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      {isError ? <p className="text-hud-danger">{t('loadError')}</p> : (
        <dl className="grid grid-cols-2 gap-2">
          <div><dt className="hud-label">{t('widget.installed')}</dt><dd className="font-mono text-lg">{data ? data.modules.filter((m) => m.installed).length : '—'}</dd></div>
          <div><dt className="hud-label">{t('widget.updates')}</dt><dd className={`font-mono text-lg ${updates ? 'text-hud-warn' : ''}`}>{data ? updates : '—'}</dd></div>
        </dl>
      )}
      {data?.running && <p className="text-hud-primary">{t(`steps.${data.running.step}`)} · {data.running.percent} %</p>}
      <Button onClick={() => open(MODULE_ID, { w: 1000, h: 700 })}>{t('widget.open')}</Button>
    </div>
  );
}
