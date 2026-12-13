import { useTranslation } from 'react-i18next';

export interface WorkspaceProps {
  initialInstanceId?: string;
}

export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:template');
  return (
    <div className="bg-hud-surface text-hud-primary p-4">
      {t('workspace.title')} {initialInstanceId}
    </div>
  );
}
