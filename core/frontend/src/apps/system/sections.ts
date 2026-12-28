import { lazy } from 'react';

/** Sections des paramètres système (admin) : barre latérale du bureau et onglet « Système » de la vue Pocket. */
export const SYSTEM_SECTIONS = [
  { id: 'integrations', icon: 'plug', admin: true, C: lazy(() => import('./IntegrationsSection')) },
  { id: 'updates', icon: 'download', admin: true, C: lazy(() => import('./UpdatesSection')) },
  { id: 'backup', icon: 'database', admin: true, C: lazy(() => import('./BackupSection')) },
  { id: 'identity', icon: 'shield', admin: true, C: lazy(() => import('./IdentityProvidersSection')) },
  { id: 'sso', icon: 'key', admin: true, C: lazy(() => import('./SsoClientsSection')) },
  { id: 'license', icon: 'key', admin: true, C: lazy(() => import('./LicenseSection')) },
  { id: 'satellites', icon: 'server', admin: true, C: lazy(() => import('./SatellitesSection')) },
  { id: 'modules', icon: 'layers', admin: true, C: lazy(() => import('./ModulesSection')) },
  { id: 'general', icon: 'sliders', admin: true, C: lazy(() => import('./GeneralSection')) },
  { id: 'performance', icon: 'activity', admin: true, C: lazy(() => import('./PerformanceSection')) },
  { id: 'ai', icon: 'cpu', admin: true, C: lazy(() => import('./AiMcpSection')) },
  { id: 'audit', icon: 'list', admin: true, C: lazy(() => import('./AuditSection')) },
] as const;
