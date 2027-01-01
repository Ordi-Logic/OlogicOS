import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// TOTP RFC 6238 (SHA-1, 6 chiffres, pas de 30 s) — implémentation native, sans dépendance.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_S = 30;
const DIGITS = 6;

export function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('base32 invalide');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const generateSecret = () => base32Encode(randomBytes(20));

/** Code HOTP (RFC 4226) pour un compteur donné. */
export function hotp(secretBuf, counter, { algorithm = 'SHA1', digits = DIGITS } = {}) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algorithm.toLowerCase(), secretBuf).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const totpAt = (secretB32, timeMs = Date.now()) => hotp(base32Decode(secretB32), Math.floor(timeMs / 1000 / STEP_S));

const safeEq = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Vérifie un code TOTP avec une tolérance de ±`window` pas. Retourne le pas (compteur) accepté, ou null.
 * `lastStep` (anti-rejeu) : un pas déjà consommé (≤ lastStep) est refusé.
 */
export function verifyTotp(secretB32, code, { now = Date.now(), window = 1, lastStep = -1 } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretB32);
  const current = Math.floor(now / 1000 / STEP_S);
  let matched = null;
  for (let d = -window; d <= window; d++) {
    const step = current + d;
    // Pas de sortie anticipée : durée constante quel que soit le pas qui correspond.
    if (safeEq(hotp(key, step), code) && step > lastStep && (matched === null || step > matched)) matched = step;
  }
  return matched;
}

export const otpauthUri = (account, secret, issuer = 'OlogicOS') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_S}`;

// Codes de secours : 8 caractères (alphabet sans ambiguïté, 40 bits) « XXXX-XXXX », usage unique, stockés en SHA-256.
const BACKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const normalizeBackupCode = (c) => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '');
export const isBackupCodeShape = (c) => /^[A-Z0-9]{8}$/.test(normalizeBackupCode(c)) && !/^\d{6}$/.test(String(c).trim());
export const hashBackupCode = (c) => createHash('sha256').update(normalizeBackupCode(c)).digest('hex');

export function generateBackupCodes(n = 8) {
  return Array.from({ length: n }, () => {
    const b = randomBytes(8);
    const s = Array.from(b, (x) => BACKUP_ALPHABET[x & 31]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
