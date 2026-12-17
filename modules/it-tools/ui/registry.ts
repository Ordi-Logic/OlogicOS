import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

export const CATEGORIES = ['network', 'security', 'dev'] as const;
export interface Tool {
  id: string;
  category: (typeof CATEGORIES)[number];
  /** true = l'outil appelle le backend d'OlogicOS ; false = exécution 100 % navigateur. */
  backend: boolean;
  Component: LazyExoticComponent<ComponentType>;
}

export const TOOLS: Tool[] = [
  { id: 'cidr', category: 'network', backend: false, Component: lazy(() => import('./tools/network/Cidr')) },
  { id: 'mac', category: 'network', backend: false, Component: lazy(() => import('./tools/network/Mac')) },
  { id: 'x509', category: 'network', backend: false, Component: lazy(() => import('./tools/network/X509')) },
  { id: 'cron', category: 'network', backend: false, Component: lazy(() => import('./tools/network/Cron')) },
  { id: 'raid', category: 'network', backend: false, Component: lazy(() => import('./tools/network/Raid')) },
  { id: 'dns', category: 'network', backend: true, Component: lazy(() => import('./tools/network/Dns')) },
  { id: 'tls', category: 'network', backend: true, Component: lazy(() => import('./tools/network/TlsInspect')) },
  { id: 'tcp', category: 'network', backend: true, Component: lazy(() => import('./tools/network/TcpCheck')) },
  { id: 'password', category: 'security', backend: false, Component: lazy(() => import('./tools/security/Password')) },
  { id: 'ssh-keys', category: 'security', backend: true, Component: lazy(() => import('./tools/security/SshKeys')) },
  { id: 'hash', category: 'security', backend: false, Component: lazy(() => import('./tools/security/Hash')) },
  { id: 'jwt', category: 'security', backend: false, Component: lazy(() => import('./tools/security/Jwt')) },
  { id: 'data-format', category: 'dev', backend: false, Component: lazy(() => import('./tools/dev/DataFormat')) },
  { id: 'encoder', category: 'dev', backend: false, Component: lazy(() => import('./tools/dev/Encoder')) },
  { id: 'regex', category: 'dev', backend: false, Component: lazy(() => import('./tools/dev/Regex')) },
  { id: 'timestamp', category: 'dev', backend: false, Component: lazy(() => import('./tools/dev/Timestamp')) },
  { id: 'diff', category: 'dev', backend: false, Component: lazy(() => import('./tools/dev/TextDiff')) },
];
