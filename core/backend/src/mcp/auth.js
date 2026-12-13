import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const WEAK = new Set(['', 'change-me', 'changeme', 'secret', 'password']);

/** Génère une clé `jmcp_<prefix>_<secret>` : seul son SHA-256 est stocké ; la clé n'est montrée qu'une fois. */
export function generateApiKey() {
  const prefix = randomBytes(4).toString('hex');
  const key = `jmcp_${prefix}_${randomBytes(24).toString('base64url')}`;
  return { key, prefix, keyHash: sha256(key) };
}

const safeEqual = (a, b) => {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Une clé racine trop faible est ignorée (même logique que JWT_SECRET) plutôt que d'ouvrir /mcp. */
export const isStrongRootKey = (k) => typeof k === 'string' && k.length >= 24 && !WEAK.has(k);

/**
 * Authentifie un en-tête `Authorization: Bearer …`.
 * Retourne un principal { type, name, modules: ['*'] | ids, readOnly } ou null.
 */
export function createMcpAuthenticator({ rootKey, apiKeysRepo }) {
  const rootDigest = isStrongRootKey(rootKey) ? sha256(rootKey) : null;
  return async function authenticate(header) {
    const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
    if (!m) return null;
    const digest = sha256(m[1]);
    if (rootDigest && safeEqual(digest, rootDigest)) return { type: 'root', name: 'root', modules: ['*'], readOnly: false };
    const row = apiKeysRepo ? await apiKeysRepo.findActiveByHash(digest) : null;
    if (!row) return null;
    apiKeysRepo.touch(row._id)?.catch?.(() => {});
    return { type: 'key', id: String(row._id), name: row.name, modules: row.modules, readOnly: row.readOnly };
  };
}

export const canAccessModule = (principal, moduleId) => principal.modules.includes('*') || principal.modules.includes(moduleId);
