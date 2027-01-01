import { apiFetch } from '../../auth/session';

export const CREDENTIAL_TYPES = ['username_password', 'ssh_key', 'api_token', 'snmp_v3', 'certificate', 'secure_note', 'totp'] as const;
export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

export interface AccessControl { allowedRoles: string[]; allowBlindUseForOperators: boolean; allowedTargets: string[] }
export interface Credential {
  id: string; label: string; folder: string; type: CredentialType; usernamePreview: string | null; description: string; tags: string[];
  expiresAt: string | null; rotationReminderDays: number | null; accessControl: AccessControl;
  createdBy: string; createdAt: string; updatedAt: string; lastUsedAt: string | null;
  canReveal: boolean; canUse: boolean; canEdit: boolean; canManageAccess: boolean; usageCount: number;
  urls?: string[]; visibility?: 'private' | 'shared'; isOwner?: boolean; canShare?: boolean; hasTotp?: boolean;
}
export interface CredentialUsage { instanceId: string; moduleId: string; name: string; enabled: boolean }
export interface VaultAuditRow {
  timestamp: string; action: string; outcome: 'success' | 'failure'; reason: string | null;
  username: string | null; credentialId: string | null; credentialLabel: string | null; ipAddress: string | null;
}

const base = '/api/vault';
const one = (id: string) => `${base}/credentials/${encodeURIComponent(id)}`;
export const vaultApi = {
  list: () => apiFetch<Credential[]>(`${base}/credentials`),
  usage: (id: string) => apiFetch<CredentialUsage[]>(`${one(id)}/usage`),
  create: (body: Record<string, unknown>) => apiFetch<Credential>(`${base}/credentials`, { method: 'POST', json: body }),
  update: (id: string, body: Record<string, unknown>) => apiFetch<Credential>(one(id), { method: 'PUT', json: body }),
  remove: (id: string) => apiFetch(one(id), { method: 'DELETE' }),
  reveal: (id: string, totpCode?: string) => apiFetch<{ type: CredentialType; secretPayload: Record<string, string> }>(`${one(id)}/reveal`, { method: 'POST', json: totpCode ? { totpCode } : {} }),
  totpCode: (id: string) => apiFetch<{ code: string; period: number; remaining: number }>(`${one(id)}/totp`, { method: 'POST' }),
  password: (length: number, charsets: string[]) => apiFetch<{ password: string }>(`${base}/generate`, { method: 'POST', json: { kind: 'password', length, charsets } }),
  sshKey: (algorithm: 'ed25519' | 'rsa') => apiFetch<{ privateKey: string; publicKey: string }>(`${base}/generate`, { method: 'POST', json: { kind: 'ssh_key', algorithm } }),
  audit: (query: Record<string, string>) => apiFetch<VaultAuditRow[]>(`${base}/audit?${new URLSearchParams(query)}`),
};

export type FieldSpec = { key: string; kind: 'text' | 'secret' | 'multiline' | 'select'; required?: boolean; options?: string[] };
/** Clé TOTP : type `totp`, et partie facultative de `username_password`. */
export const TOTP_FIELDS: FieldSpec[] = [
  { key: 'totpSecret', kind: 'secret', required: true },
  { key: 'totpAlgorithm', kind: 'select', options: ['SHA1', 'SHA256', 'SHA512'] },
  { key: 'totpDigits', kind: 'select', options: ['6', '7', '8'] },
  { key: 'totpPeriod', kind: 'text' },
];
/** Formulaire de chaque type ; le serveur reste seul juge de la validité. */
export const TYPE_FIELDS: Record<CredentialType, FieldSpec[]> = {
  username_password: [{ key: 'username', kind: 'text', required: true }, { key: 'password', kind: 'secret', required: true }],
  ssh_key: [{ key: 'username', kind: 'text', required: true }, { key: 'privateKey', kind: 'multiline', required: true }, { key: 'publicKey', kind: 'multiline' }, { key: 'passphrase', kind: 'secret' }],
  api_token: [{ key: 'token', kind: 'secret', required: true }, { key: 'tokenSecret', kind: 'secret' }, { key: 'headerName', kind: 'text' }],
  snmp_v3: [
    { key: 'username', kind: 'text', required: true },
    { key: 'authProtocol', kind: 'select', required: true, options: ['SHA', 'SHA256', 'SHA512', 'MD5'] }, { key: 'authKey', kind: 'secret', required: true },
    { key: 'privProtocol', kind: 'select', required: true, options: ['AES', 'AES128', 'AES256', 'DES'] }, { key: 'privKey', kind: 'secret', required: true },
  ],
  certificate: [{ key: 'certificatePem', kind: 'multiline', required: true }, { key: 'privateKeyPem', kind: 'multiline', required: true }, { key: 'passphrase', kind: 'secret' }],
  secure_note: [{ key: 'content', kind: 'multiline', required: true }],
  totp: [{ key: 'account', kind: 'text' }, { key: 'issuer', kind: 'text' }, ...TOTP_FIELDS],
};

export const TYPE_ICONS: Record<CredentialType, string> = {
  username_password: 'user', ssh_key: 'key', api_token: 'plug', snmp_v3: 'wifi', certificate: 'shield', secure_note: 'list', totp: 'clock',
};

export type ExpiryState = 'expired' | 'expiring' | null;
export function expiryStateOf(c: Pick<Credential, 'expiresAt' | 'rotationReminderDays'>, now = Date.now()): ExpiryState {
  if (!c.expiresAt) return null;
  const left = new Date(c.expiresAt).getTime() - now;
  if (left <= 0) return 'expired';
  return left <= (c.rotationReminderDays ?? 14) * 86_400_000 ? 'expiring' : null;
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* HTTP simple : pas d'API Clipboard */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { ta.remove(); }
}
