import { useMemo } from 'react';
import { useAuth } from '../auth/session';
import { useIsPocket } from '../shell/pocket/context';
import type { FileOpenerManifest } from '../types';
import { useModules } from './data';
import { useOpenWorkspace } from './workspace';

export interface FileOpener {
  /** Vrai si le nom (et la taille, si connue) correspond à ce que le module déclare savoir ouvrir. */
  canOpen(name: string, size?: number | null): boolean;
  open(storage: string, path: string): void;
}

export function matchesOpener(spec: FileOpenerManifest, name: string, size: number | null = null): boolean {
  if (size !== null && spec.maxBytes !== undefined && size > spec.maxBytes) return false;
  const lower = name.toLowerCase();
  if (spec.filenames?.includes(lower)) return true;
  const dot = lower.lastIndexOf('.');
  return dot >= 0 && spec.extensions.includes(lower.slice(dot + 1));
}

/**
 * Module capable d'ouvrir un fichier de `ctx.storage` (manifeste `ui.fileOpener`), ou `null` s'il n'y en a aucun
 * de chargé, visible et autorisé pour l'utilisateur. L'appelant n'a pas à connaître le module.
 */
export function useFileOpener(): FileOpener | null {
  const { data: modules } = useModules();
  const user = useAuth((s) => s.user);
  const pocket = useIsPocket();
  const openWorkspace = useOpenWorkspace();
  const allowed = user?.allowedModules ?? '*';
  const found = !pocket && user && user.role !== 'viewer'
    ? modules?.find((m) => m.status === 'loaded' && !m.hidden && m.manifest?.ui?.fileOpener && (allowed === '*' || allowed.includes(m.id)))
    : undefined;
  const id = found?.id;
  const spec = found?.manifest?.ui?.fileOpener;
  return useMemo(() => (id && spec ? {
    canOpen: (name: string, size: number | null = null) => matchesOpener(spec, name, size),
    open: (storage: string, path: string) => openWorkspace(id, { file: { storage, path }, w: 1000, h: 640 }),
  } : null), [id, spec]); // eslint-disable-line react-hooks/exhaustive-deps
}
