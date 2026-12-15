import { verify } from 'node:crypto';
import { LicenseError } from './errors.js';
import { FEATURES, TIERS } from './editions.js';

export const KEY_PREFIX = 'OLOGIC-V1';
export const MAX_KEY_LENGTH = 4096;
const B64URL = /^[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const b64urlEncode = (buf) => Buffer.from(buf).toString('base64url');
/** Texte signé : préfixe de version inclus (une signature V1 ne peut pas être rejouée sous un autre format). */
export const signingInput = (payloadB64) => Buffer.from(`${KEY_PREFIX}.${payloadB64}`, 'utf8');

const isoDate = (v, { nullable = false } = {}) => {
  if (v === null || v === undefined) { if (nullable) return null; throw new LicenseError('INVALID_LICENSE_FORMAT'); }
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(t)) throw new LicenseError('INVALID_LICENSE_FORMAT');
  return new Date(t).toISOString();
};

/** Valide et normalise le payload (champs inconnus ignorés, fonctionnalités inconnues écartées). */
export function normalizePayload(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new LicenseError('INVALID_LICENSE_FORMAT');
  const bad = () => new LicenseError('INVALID_LICENSE_FORMAT');
  if (typeof p.licenseId !== 'string' || !UUID.test(p.licenseId)) throw bad();
  if (typeof p.licensedTo !== 'string' || !p.licensedTo.trim() || p.licensedTo.length > 200) throw bad();
  if (!TIERS.includes(p.tier)) throw bad();
  if (!Number.isInteger(p.maxInstances) || p.maxInstances < -1 || p.maxInstances === 0 || p.maxInstances > 100_000) throw bad();
  if (!Array.isArray(p.features) || p.features.length > 50 || p.features.some((f) => typeof f !== 'string')) throw bad();
  return {
    licenseId: p.licenseId.toLowerCase(),
    licensedTo: p.licensedTo.trim(),
    tier: p.tier,
    maxInstances: p.maxInstances,
    features: [...new Set(p.features.filter((f) => FEATURES.includes(f)))],
    issuedAt: isoDate(p.issuedAt),
    expiresAt: isoDate(p.expiresAt, { nullable: true }),
    supportUntil: isoDate(p.supportUntil, { nullable: true }),
  };
}

/** Décode sans vérifier la signature (affichage CLI/support uniquement — ne jamais s'y fier pour accorder des droits). */
export function decodeUnverified(key) {
  const parts = String(key ?? '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX || !B64URL.test(parts[1])) throw new LicenseError('INVALID_LICENSE_FORMAT');
  try { return normalizePayload(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))); } catch (e) {
    throw e instanceof LicenseError ? e : new LicenseError('INVALID_LICENSE_FORMAT');
  }
}

/**
 * Vérifie une clé `OLOGIC-V1.<payload>.<signature>` contre la clé publique (KeyObject Ed25519). 100 % hors ligne.
 * @returns le payload normalisé ; lève LicenseError (INVALID_LICENSE_FORMAT | INVALID_LICENSE_SIGNATURE).
 */
export function verifyLicenseKey(key, publicKey) {
  if (typeof key !== 'string') throw new LicenseError('INVALID_LICENSE_FORMAT');
  const text = key.trim();
  if (!text || text.length > MAX_KEY_LENGTH) throw new LicenseError('INVALID_LICENSE_FORMAT');
  const parts = text.split('.');
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX || !B64URL.test(parts[1]) || !B64URL.test(parts[2])) throw new LicenseError('INVALID_LICENSE_FORMAT');
  const signature = Buffer.from(parts[2], 'base64url');
  if (signature.length !== 64) throw new LicenseError('INVALID_LICENSE_SIGNATURE');
  let ok = false;
  try { ok = !!publicKey && verify(null, signingInput(parts[1]), publicKey, signature); } catch { ok = false; }
  if (!ok) throw new LicenseError('INVALID_LICENSE_SIGNATURE');
  let raw;
  try { raw = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { throw new LicenseError('INVALID_LICENSE_FORMAT'); }
  return normalizePayload(raw);
}
