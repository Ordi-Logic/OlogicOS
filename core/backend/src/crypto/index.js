import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGO = 'aes-256-gcm';
const HEX64 = /^[0-9a-fA-F]{64}$/;

function parseKey(id, hex) {
  if (!HEX64.test(hex)) {
    throw new Error(`Clé de chiffrement "${id}" invalide (MASTER_ENCRYPTION_KEY ou OLD_ENCRYPTION_KEYS) : 64 caractères hexadécimaux attendus (openssl rand -hex 32)`);
  }
  return Buffer.from(hex, 'hex');
}

/**
 * Service de chiffrement AES-256-GCM avec clés versionnées.
 * Format stocké : { v: keyId, iv, tag, ct } (tous en base64 sauf v).
 * `aad` (données authentifiées additionnelles) lie le chiffré à son contexte
 * (ex: "<moduleId>:<instanceId>:<champ>") : un secret déplacé ne se déchiffre plus.
 */
export function createCrypto({ masterKey, masterKeyId = 'k1', oldKeys = '' }) {
  if (!masterKey) throw new Error('MASTER_ENCRYPTION_KEY manquante');
  const keys = new Map();
  keys.set(masterKeyId, parseKey(masterKeyId, masterKey));
  for (const entry of oldKeys.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [id, hex] = entry.split(':');
    if (!id || !hex) throw new Error('OLD_ENCRYPTION_KEYS : format attendu "id:hex,id:hex"');
    if (keys.has(id)) throw new Error(`Identifiant de clé dupliqué : ${id}`);
    keys.set(id, parseKey(id, hex));
  }

  const aadBuf = (aad) => (aad === undefined || aad === null ? null : Buffer.from(String(aad), 'utf8'));

  function encrypt(plaintext, aad) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGO, keys.get(masterKeyId), iv);
    const a = aadBuf(aad);
    if (a) cipher.setAAD(a);
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return {
      v: masterKeyId,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ct: ct.toString('base64'),
    };
  }

  function decrypt(payload, aad) {
    if (!isEncrypted(payload)) throw new Error('Charge chiffrée invalide');
    const key = keys.get(payload.v);
    if (!key) throw new Error(`Clé de chiffrement inconnue : ${payload.v}`);
    const decipher = createDecipheriv(ALGO, key, Buffer.from(payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    const a = aadBuf(aad);
    if (a) decipher.setAAD(a);
    // final() lève si le tag, le chiffré ou l'AAD ont été altérés.
    return Buffer.concat([decipher.update(Buffer.from(payload.ct, 'base64')), decipher.final()]).toString('utf8');
  }

  /** Rechiffre avec la clé courante (rotation). Retourne le même objet si déjà à jour. */
  function reencrypt(payload, aad) {
    return payload.v === masterKeyId ? payload : encrypt(decrypt(payload, aad), aad);
  }

  return { encrypt, decrypt, reencrypt, currentKeyId: masterKeyId };
}

export function isEncrypted(p) {
  return !!p && typeof p === 'object' && ['v', 'iv', 'tag', 'ct'].every((k) => typeof p[k] === 'string');
}

export const MASK = '********';
