import { lazy, type ComponentType } from 'react';

export interface CoreApp { id: string; icon: string; w: number; h: number; adminOnly?: boolean; /** Masquée du lanceur pour les autres rôles. */ roles?: string[]; Component: ComponentType }

// Applications du cœur : indépendantes des modules (règle d'or n°1).
export const CORE_APPS: CoreApp[] = [
  { id: 'instances', icon: 'layers', w: 900, h: 540, Component: lazy(() => import('./InstancesApp')) },
  { id: 'events', icon: 'list', w: 820, h: 480, Component: lazy(() => import('./EventsApp')) },
  { id: 'mcpkeys', icon: 'key', w: 820, h: 460, adminOnly: true, Component: lazy(() => import('./McpKeysApp')) },
  { id: 'vault', icon: 'lock', w: 1000, h: 600, roles: ['admin', 'operator', 'viewer'], Component: lazy(() => import('./vault/VaultWindow')) },
  { id: 'about', icon: 'shield', w: 520, h: 400, Component: lazy(() => import('./AboutApp')) },
  { id: 'profile', icon: 'user', w: 880, h: 600, Component: lazy(() => import('./profile/ProfileApp')) },
  { id: 'users', icon: 'user', w: 940, h: 620, roles: ['admin'], Component: lazy(() => import('./users/UsersApp')) },
  { id: 'system', icon: 'shield', w: 880, h: 600, roles: ['admin'], Component: lazy(() => import('./SystemSettingsApp')) },
  { id: 'preferences', icon: 'sliders', w: 560, h: 520, Component: lazy(() => import('./PreferencesApp')) },
];

export const coreApp = (id: string) => CORE_APPS.find((a) => a.id === id);
