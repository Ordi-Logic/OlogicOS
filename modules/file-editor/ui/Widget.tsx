import { useTranslation } from 'react-i18next';
import { Button, Icon, useOpenWorkspace, type WidgetProps } from '@ologicos/sdk';
import { MODULE_ID } from './api';

export default function Widget({ compact = false }: WidgetProps) {
  const { t } = useTranslation('mod:file-editor');
  const open = useOpenWorkspace();
  return (
    <div className={`flex flex-col gap-2 text-hud-text ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}>
      <div className="flex items-center gap-2">
        <Icon name="edit" size={16} className="shrink-0 text-hud-accent" />
        <span className="min-w-0 flex-1">{t('widget.hint')}</span>
      </div>
      <Button onClick={() => open(MODULE_ID, { w: 1000, h: 640 })}>{t('widget.open')}</Button>
    </div>
  );
}
