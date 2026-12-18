import { randomBytes, scrypt, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 32;
export const TOKEN_PREFIX = 'owsk_';

const eq = (a, b) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Hachage d'un mot de passe : scrypt + sel aléatoire. Retourne `{ salt, hash }` en hexadécimal. */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(String(password), salt, KEYLEN, SCRYPT);
  return { salt: salt.toString('hex'), hash: key.toString('hex') };
}

const DUMMY = { salt: '00'.repeat(16), hash: '00'.repeat(KEYLEN) };
/** Vérification à temps constant : un compte inconnu coûte le même calcul qu'un compte connu. */
export async function verifyPassword(password, rec) {
  const r = rec?.salt && rec?.hash ? rec : DUMMY;
  const key = await scryptAsync(String(password), Buffer.from(r.salt, 'hex'), KEYLEN, SCRYPT);
  return eq(key.toString('hex'), r.hash) && r === rec;
}

export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
export function newToken() { const raw = `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`; return { token: raw, hash: sha256(raw), prefix: raw.slice(0, TOKEN_PREFIX.length + 4) }; }

/** `Authorization: Basic …` → { user, password } | null (limites de taille strictes). */
export function parseBasic(header) {
  const m = /^Basic\s+([A-Za-z0-9+/=]{1,1400})$/i.exec(String(header ?? ''));
  if (!m) return null;
  const s = Buffer.from(m[1], 'base64').toString('utf8');
  const i = s.indexOf(':');
  if (i <= 0 || i > 128 || s.length - i > 512) return null;
  return { user: s.slice(0, i), password: s.slice(i + 1) };
}
export function parseBearer(header) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{8,200})$/.exec(String(header ?? ''));
  return m ? m[1] : null;
}

/** Lien signé : `_olsig=<expiration s>.<hmac>` lié au chemin (décodé, sans requête). */
export function signLink(secret, path, expiresAtSec) {
  const mac = createHmac('sha256', secret).update(`${expiresAtSec}|${path}`).digest('base64url');
  return `${expiresAtSec}.${mac}`;
}
export function verifyLink(secret, path, sig, nowMs = Date.now()) {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{20,64})$/.exec(String(sig ?? ''));
  if (!m || Number(m[1]) * 1000 < nowMs) return false;
  return eq(signLink(secret, path, m[1]), sig);
}

/** Verrouillage progressif par clé (ip|compte) : 5 échecs libres puis 2^n secondes (plafonné à 15 min). */
export function createLockout({ now = Date.now, max = 10_000 } = {}) {
  const m = new Map();
  return {
    blockedFor(key) { const e = m.get(key); return e && e.until > now() ? Math.ceil((e.until - now()) / 1000) : 0; },
    fail(key) {
      if (m.size >= max) m.delete(m.keys().next().value);
      const e = m.get(key) ?? { n: 0, until: 0 };
      e.n++; if (e.n > 5) e.until = now() + Math.min(900, 2 ** (e.n - 5)) * 1000;
      m.set(key, e);
    },
    ok(key) { m.delete(key); },
  };
}

/** Limiteur de débit par IP (fenêtre glissante par minute, mémoire bornée). */
export function createRateLimiter({ now = Date.now, max = 20_000 } = {}) {
  const m = new Map();
  return {
    /** true = requête autorisée */
    hit(ip, perMin) {
      if (!perMin) return true;
      const t = now();
      let e = m.get(ip);
      if (!e || t - e.start >= 60_000) { if (!e && m.size >= max) m.delete(m.keys().next().value); e = { start: t, n: 0 }; m.set(ip, e); }
      return ++e.n <= perMin;
    },
  };
}
