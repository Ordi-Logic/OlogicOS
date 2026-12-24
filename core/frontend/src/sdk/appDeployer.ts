import { useMemo } from 'react';
import { useAuth } from '../auth/session';
import { useModules } from './data';
import { useOpenWorkspace } from './workspace';

/** `open(moduleId)` : ouvre le catalogue d'applications sur les recettes liées à ce module ; sans argument, tout le catalogue. */
export interface AppDeployer { open(moduleId?: string): void }

/**
 * Module qui déploie des applications (manifeste `ui.appDeployer`), ou `null` s'il n'y en a aucun de chargé, visible et
 * autorisé pour l'utilisateur (admin ou opérateur). L'appelant n'a pas à connaître le module.
 */
export function useAppDeployer(): AppDeployer | null {
  const { data: modules } = useModules();
  const user = useAuth((s) => s.user);
  const openWorkspace = useOpenWorkspace();
  const allowed = user?.allowedModules ?? '*';
  const id = user && user.role !== 'viewer'
    ? modules?.find((m) => m.status === 'loaded' && !m.hidden && m.manifest?.ui?.appDeployer && (allowed === '*' || allowed.includes(m.id)))?.id
    : undefined;
  return useMemo(() => (id ? { open: (moduleId?: string) => openWorkspace(id, { app: moduleId, w: 1100, h: 740 }) } : null), [id]); // eslint-disable-line react-hooks/exhaustive-deps
}
