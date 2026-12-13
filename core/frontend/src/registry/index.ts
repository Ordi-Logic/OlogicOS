import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { addModuleLocale } from '../i18n';
import type { Locale, Manifest, SettingsProps, WidgetProps, WorkspaceProps } from '../types';

type Loader<P> = () => Promise<{ default: ComponentType<P> }>;
type Lazy<P> = LazyExoticComponent<ComponentType<P>>;

export interface ModuleUi {
  id: string;
  manifest: Manifest;
  Widget?: Lazy<WidgetProps>;
  Workspace?: Lazy<WorkspaceProps>;
  Settings?: Lazy<SettingsProps>;
  locales: Partial<Record<Locale, object>>;
}

export interface GlobSources {
  manifests: Record<string, Manifest>;
  widgets: Record<string, Loader<WidgetProps>>;
  workspaces: Record<string, Loader<WorkspaceProps>>;
  settings: Record<string, Loader<SettingsProps>>;
  locales: Record<string, object>;
}

const idOf = (path: string, re: RegExp) => re.exec(path)?.[1];

/** Construit le registre à partir des résultats de `import.meta.glob` (pure : testable avec de fausses sources). */
export function createRegistry(src: GlobSources): Map<string, ModuleUi> {
  const reg = new Map<string, ModuleUi>();
  for (const [path, manifest] of Object.entries(src.manifests)) {
    const id = idOf(path, /\/([^/]+)\/module\.json$/);
    if (!id || id.startsWith('_') || manifest?.id !== id) continue; // `_template` et manifestes incohérents ignorés
    reg.set(id, { id, manifest, locales: {} });
  }
  const attach = <P,>(table: Record<string, Loader<P>>, re: RegExp, key: 'Widget' | 'Workspace' | 'Settings') => {
    for (const [path, loader] of Object.entries(table)) {
      const id = idOf(path, re);
      const entry = id ? reg.get(id) : undefined;
      if (entry) (entry as unknown as Record<string, unknown>)[key] = lazy(loader as Loader<unknown>);
    }
  };
  attach(src.widgets, /\/([^/]+)\/ui\/Widget\.tsx$/, 'Widget');
  attach(src.workspaces, /\/([^/]+)\/ui\/Workspace\.tsx$/, 'Workspace');
  attach(src.settings, /\/([^/]+)\/ui\/Settings\.tsx$/, 'Settings');
  for (const [path, bundle] of Object.entries(src.locales)) {
    const m = /\/([^/]+)\/locales\/(fr|en)\.json$/.exec(path);
    const entry = m ? reg.get(m[1]!) : undefined;
    if (entry && m) entry.locales[m[2] as Locale] = bundle;
  }
  return reg;
}

// Découverte à la compilation : ajouter un module = ajouter un dossier, puis recompiler.
// (`@modules` pointe sur /modules ; surchargé par OLOGICOS_MODULES_DIR pour les tests E2E.)
// `[!_]*` : les dossiers commençant par « _ » (_template) ne sont jamais embarqués (la négation `!…` ne s'applique pas aux alias).
export const registry = createRegistry({
  manifests: import.meta.glob<Manifest>('@modules/[!_]*/module.json', { eager: true, import: 'default' }),
  widgets: import.meta.glob<{ default: ComponentType<WidgetProps> }>('@modules/[!_]*/ui/Widget.tsx') as GlobSources['widgets'],
  workspaces: import.meta.glob<{ default: ComponentType<WorkspaceProps> }>('@modules/[!_]*/ui/Workspace.tsx') as GlobSources['workspaces'],
  settings: import.meta.glob<{ default: ComponentType<SettingsProps> }>('@modules/[!_]*/ui/Settings.tsx') as GlobSources['settings'],
  locales: import.meta.glob<object>('@modules/[!_]*/locales/*.json', { eager: true, import: 'default' }),
});

/** Fusionne les traductions des modules dans i18next (espace `mod:<id>`). */
export function registerModuleLocales(reg: Map<string, ModuleUi> = registry): void {
  for (const ui of reg.values()) for (const [lng, bundle] of Object.entries(ui.locales)) addModuleLocale(ui.id, lng as Locale, bundle);
}

export const getModuleUi = (id: string) => registry.get(id);
