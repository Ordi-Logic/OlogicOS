import { createPublicKey } from 'node:crypto';

/**
 * Clé publique Ed25519 officielle d'Ordi-Logic (PEM SPKI). À renseigner avec la sortie de
 * `node scripts/generate-license.js --init-keys`. Tant qu'elle est vide, aucune clé de licence n'est acceptée
 * (le produit reste en édition Community : jamais de blocage).
 * Surcharge possible (tests, environnements internes) : OLOGICOS_LICENSE_PUBLIC_KEY (PEM ou DER SPKI en base64).
 */
export const OFFICIAL_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAtae/065SQTHjgYqVhZUxjWVuS6X0G3qn8nmnn1Y0lO4=
-----END PUBLIC KEY-----`;

/** Retourne un KeyObject Ed25519, ou null si absent/invalide (jamais d'exception). */
export function resolvePublicKey(env = process.env) {
  const raw = (env.OLOGICOS_LICENSE_PUBLIC_KEY || OFFICIAL_PUBLIC_KEY_PEM || '').trim();
  if (!raw) return null;
  try {
    const key = raw.includes('BEGIN')
      ? createPublicKey(raw.replace(/\\n/g, '\n'))
      : createPublicKey({ key: Buffer.from(raw, 'base64'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch { return null; }
}
