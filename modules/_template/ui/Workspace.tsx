import { useTranslation } from 'react-i18next';

export interface WorkspaceProps {
  initialInstanceId?: string;
}

// Données serveur : `useLiveData` ; actions : `useAction` (voir docs/creer-un-module.md, « Lire et agir »).
export default function Workspace({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:template');
  return (
    <div className="bg-hud-surface text-hud-primary p-4">
      {t('workspace.title')} {initialInstanceId}
    </div>
  );
}
