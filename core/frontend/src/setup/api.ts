import { useQuery } from '@tanstack/react-query';

export interface SetupStatus {
  isInitialized: boolean; deploymentMode: 'native' | 'docker'; mongoConnected: boolean; dataDir: string;
  setupTokenRequired: boolean; mongoEnvLocked: boolean; profiles: string[];
}
export interface DiscoveredHost { ip: string; openPorts: number[]; title: string; suggestions: { moduleId: string; reason: string; confidence: string }[]; ollama: boolean }
export interface ScanState { id: string; cidr: string; status: 'running' | 'done' | 'cancelled' | 'error'; total: number; scanned: number; hosts: DiscoveredHost[] }
export class SetupError extends Error { constructor(public status: number, public code: string, public details: string[] = []) { super(code); } }

let token = '';
export const setSetupToken = (t: string) => { token = t.trim(); };

/** Appel aux routes publiques de l'assistant (jeton d'installation joint s'il est saisi). */
export async function setupFetch<T>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.json !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['x-setup-token'] = token;
  const res = await fetch(`/api/system/setup/${path}`, { method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'), headers, body: init.json !== undefined ? JSON.stringify(init.json) : undefined, credentials: 'same-origin' });
  const text = await res.text();
  let body: unknown = null; try { body = text ? JSON.parse(text) : null; } catch { /* corps non JSON */ }
  if (!res.ok) { const b = (body ?? {}) as { error?: string; code?: string; details?: unknown }; throw new SetupError(res.status, b.error ?? b.code ?? 'generic', Array.isArray(b.details) ? b.details.map(String) : []); }
  return body as T;
}

/** Envoie une archive de sauvegarde à l'installation neuve (corps brut, phrase de passe en en-tête). */
export async function restoreBackup(file: File, passphrase: string): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/octet-stream', 'x-backup-passphrase': encodeURIComponent(passphrase) };
  if (token) headers['x-setup-token'] = token;
  const res = await fetch('/api/system/setup/restore', { method: 'POST', headers, body: file, credentials: 'same-origin' });
  if (res.ok) return;
  const b = (await res.json().catch(() => ({}))) as { error?: string };
  throw new SetupError(res.status, b.error ?? 'generic');
}

export const SETUP_STATUS_KEY = ['setup-status'];
/** État d'initialisation : interrogé uniquement tant que personne n'est connecté. Une erreur = on suppose « déjà installé » (écran de connexion). */
export function useSetupStatus(enabled: boolean) {
  return useQuery({ queryKey: SETUP_STATUS_KEY, queryFn: () => setupFetch<SetupStatus>('status'), enabled, retry: 1, staleTime: Infinity });
}

export interface SetupModule {
  id: string; edition: 'homelab' | 'pro' | 'enterprise'; name: { fr: string; en: string }; description: { fr: string; en: string };
  interactions: { module: string; note: { fr: string; en: string } }[]; installed: boolean; local: boolean; compatible: boolean; sha: string | null;
}
export interface SetupModules {
  blocked: string | null; running: { step: string; percent: number } | null; presets: Record<string, string[]>;
  errors: { edition: string; code: string }[]; modules: SetupModule[];
}
export interface SetupModulesStatus {
  running: { step: string; percent: number } | null;
  last: { historyId: string; status: 'running' | 'completed' | 'failed' | 'rolled_back'; code: string | null } | null;
}
