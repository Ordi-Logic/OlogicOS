import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InstancePicker, useModuleEvents, type WorkspaceProps } from '@ologicos/sdk';

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:demo');
  const [id, setId] = useState<string | undefined>(initialInstanceId);
  const [last, setLast] = useState('');
  useModuleEvents('demo', id, (ev) => setLast(ev.type));
  return (
    <div className="flex flex-col gap-2 p-4 text-hud-text">
      <h2 className="text-hud-primary">{t('workspace.title')}</h2>
      <InstancePicker moduleId="demo" value={id} onChange={setId} />
      <p data-testid="demo-last">{last}</p>
    </div>
  );
}
