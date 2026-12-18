import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Jeton `olenr_<id>.<secret>` (enrôlement, usage unique) ou `olsat_<id>.<secret>` (session durable). Seul le hash est stocké. */
export function generateToken(kind, satelliteId) {
  const prefix = kind === 'enroll' ? 'olenr' : 'olsat';
  const token = `${prefix}_${satelliteId}.${randomBytes(24).toString('base64url')}`;
  return { token, hash: sha256(token) };
}

/** Extrait l'identifiant du satellite visé sans rien révéler de la validité du secret. */
export function parseToken(kind, token) {
  const prefix = kind === 'enroll' ? 'olenr_' : 'olsat_';
  if (typeof token !== 'string' || token.length > 200 || !token.startsWith(prefix)) return null;
  const dot = token.indexOf('.');
  return dot > prefix.length ? token.slice(prefix.length, dot) : null;
}

/** Comparaison en temps constant du hash stocké avec le jeton présenté. */
export function tokenMatches(storedHash, token) {
  if (typeof storedHash !== 'string' || typeof token !== 'string') return false;
  const a = Buffer.from(storedHash); const b = Buffer.from(sha256(token));
  return a.length === b.length && timingSafeEqual(a, b);
}
