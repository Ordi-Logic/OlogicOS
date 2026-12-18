// Types et petits utilitaires partagés par les composants du module.
export const MODULE_ID = 'ssh-bastion';
export const base = `/api/modules/${MODULE_ID}`;
export type OsType = 'linux' | 'cisco-ios' | 'cisco-aireos' | 'freebsd';
export type Env = 'dev' | 'prod' | 'network';

export interface Target {
  id: string; sourceModule: string; sourceInstanceId: string; name: string; host: string; port: number; username: string;
  osType: OsType; group: string | null; environment: Env | null;
}
export interface AdhocCreds { host: string; port: number; username: string; password?: string; privateKey?: string; hostKeySha256: string; osType: OsType; /** Instance ssh-bastion (sur un satellite) dont le site ouvre la connexion ; absent = console maître. */ fromInstanceId?: string }
/** Ce qu'une session demande d'ouvrir ; `adhoc` n'est jamais persisté (mémoire du composant uniquement). */
export interface OpenSpec { targetId?: string; adhoc?: AdhocCreds }
export interface Snippet { id: string; env: string; title: string; command: string; runDirect: boolean; builtin?: boolean }
export interface AuditEntry { sessionId: string; userId: string; targetName: string; targetHost: string; sourceModule: string; startedAt: string; endedAt: string | null; durationSec: number | null; closeReason?: string; transcript?: string; truncated?: boolean }
export interface ActiveSession { sessionId: string; targetName: string; targetHost: string; startedAt: string }

/** Criticité d'un onglet : production > réseau > reste. Tokens sémantiques uniquement (jamais de couleur en dur). */
export function envOf(t: { environment?: Env | null; osType?: OsType } | null | undefined): Env {
  if (t?.environment === 'prod') return 'prod';
  if (t?.environment === 'network' || t?.osType === 'cisco-ios' || t?.osType === 'cisco-aireos') return 'network';
  return 'dev';
}
export const envClass: Record<Env, string> = { prod: 'border-hud-danger text-hud-danger', network: 'border-hud-accent text-hud-accent', dev: 'border-hud-border text-hud-muted' };

/** `user@host[:port]` → composants, ou null. */
export function parseQuick(s: string): { username: string; host: string; port: number } | null {
  const m = /^([A-Za-z0-9_][A-Za-z0-9_.-]{0,63})@([A-Za-z0-9.:-]{1,253}?)(?::(\d{1,5}))?$/.exec(s.trim());
  if (!m) return null;
  const port = m[3] ? Number(m[3]) : 22;
  return port >= 1 && port <= 65535 ? { username: m[1], host: m[2], port } : null;
}
export const b64ToBytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
