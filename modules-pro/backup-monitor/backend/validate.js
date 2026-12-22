// Validation des entrées avant tout appel réseau : tout ce qui part dans un chemin d'API ou un corps passe ici.
export class BkError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export const STORE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const BACKUP_TYPES = ['vm', 'ct', 'host'];
export const BACKUP_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
// Les UPID PBS échappent « : » et « / » du worker_id en \x3a / \x2f : le backslash est donc autorisé.
export const UPID = /^UPID:[A-Za-z0-9._:@!\\-]{1,300}$/;
export const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export const ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/@ -]{0,127}$/;
export const TOKEN_ID = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9._-]{1,64}![A-Za-z0-9._-]{1,64}$/;
export const SECRET = /^[^\s\r\n]{8,200}$/;
export const PROVIDERS = ['pbs', 'pve-backup', 'truenas-sync', 'webhook-push'];
export const ASSET_TYPES = ['vm', 'ct', 'host', 'task', 'db', 'file', 'other'];

const bad = () => new BkError('invalid_input');

export function checkStore(v) { if (typeof v !== 'string' || !STORE.test(v)) throw bad(); return v; }
export function checkBackupType(v) { if (!BACKUP_TYPES.includes(v)) throw bad(); return v; }
export function checkBackupId(v) { if (typeof v !== 'string' || !BACKUP_ID.test(v)) throw bad(); return v; }
export function checkBackupTime(v) { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 4_102_444_800) throw bad(); return n; }
export function checkUpid(v) { if (typeof v !== 'string' || !UPID.test(v)) throw bad(); return v; }
export function checkJobId(v) { if (typeof v !== 'string' || !JOB_ID.test(v)) throw bad(); return v; }
export function checkTaskId(v) { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647) throw bad(); return n; }
export function checkTnKind(v) { if (v !== 'replication' && v !== 'cloudsync') throw bad(); return v; }

/** Cible (store + groupe optionnel) d'une vérification : le groupe exige type ET id. */
export function checkVerifyTarget(b = {}) {
  const out = { store: checkStore(b.store) };
  if (b.backupType !== undefined || b.backupId !== undefined) {
    out.backupType = checkBackupType(b.backupType);
    out.backupId = checkBackupId(b.backupId);
    if (b.backupTime !== undefined) out.backupTime = checkBackupTime(b.backupTime);
  }
  return out;
}

/** Valide le jeu de champs d'une configuration selon providerType (les « requis si » du manifeste). */
export function checkConfig(cfg) {
  if (!PROVIDERS.includes(cfg.providerType)) return 'invalid_provider';
  if (cfg.providerType === 'webhook-push') return null;
  if (!cfg.baseUrl) return 'invalid_target';
  if (!cfg.apiTokenSecret) return 'AUTH';
  if (cfg.providerType !== 'truenas-sync') {
    if (!cfg.apiTokenId) return 'AUTH';
    if (!TOKEN_ID.test(String(cfg.apiTokenId))) return 'invalid_token';
  }
  return null;
}
