import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useModuleEvents, type WidgetProps } from '@ologicos/sdk';

export default function Widget({ instanceId, mode }: WidgetProps) {
  const { t } = useTranslation();
  const [ticks, setTicks] = useState(0);
  useModuleEvents('demo', mode === 'single' ? instanceId : undefined, (ev) => { if (ev.type === 'demo.tick') setTicks((n) => n + 1); });
  return (
    <div className="p-3 text-hud-text" data-testid="demo-widget">
      <p className="hud-label">{mode === 'single' ? instanceId : t('mod:demo.widget.aggregate', { defaultValue: '' })}</p>
      <p className="text-2xl text-hud-primary" data-testid="demo-ticks">{ticks}</p>
    </div>
  );
}
