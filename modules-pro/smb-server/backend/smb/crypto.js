import { createCipheriv, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Primitives du protocole SMB/NTLM absentes d'OpenSSL 3 (MD4, RC4) ou de `node:crypto` (AES-CMAC), en JavaScript pur.
 * Aucun secret n'est journalisé ici ; les comparaisons de preuves sont à temps constant.
 */

const rol = (v, s) => ((v << s) | (v >>> (32 - s))) | 0;

/** MD4 (RFC 1320). Nécessaire au hash NT ; ne sert à rien d'autre. */
export function md4(input) {
  const msg = Buffer.from(input);
  const blocks = ((msg.length + 8) >>> 6) + 1;
  const buf = Buffer.alloc(blocks * 64);
  msg.copy(buf);
  buf[msg.length] = 0x80;
  buf.writeUInt32LE((msg.length * 8) >>> 0, buf.length - 8);
  buf.writeUInt32LE(Math.floor((msg.length * 8) / 2 ** 32), buf.length - 4);
  let a = 0x67452301; let b = 0xefcdab89 | 0; let c = 0x98badcfe | 0; let d = 0x10325476;
  const X = new Array(16);
  const F = (x, y, z) => (x & y) | (~x & z);
  const G = (x, y, z) => (x & y) | (x & z) | (y & z);
  const H = (x, y, z) => x ^ y ^ z;
  const R2 = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];
  const R3 = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
  const S1 = [3, 7, 11, 19]; const S2 = [3, 5, 9, 13]; const S3 = [3, 9, 11, 15];
  for (let o = 0; o < buf.length; o += 64) {
    for (let i = 0; i < 16; i++) X[i] = buf.readInt32LE(o + i * 4);
    const [aa, bb, cc, dd] = [a, b, c, d];
    for (let i = 0; i < 16; i++) { const t = rol((a + F(b, c, d) + X[i]) | 0, S1[i & 3]); a = d; d = c; c = b; b = t; }
    for (let i = 0; i < 16; i++) { const t = rol((a + G(b, c, d) + X[R2[i]] + 0x5a827999) | 0, S2[i & 3]); a = d; d = c; c = b; b = t; }
    for (let i = 0; i < 16; i++) { const t = rol((a + H(b, c, d) + X[R3[i]] + 0x6ed9eba1) | 0, S3[i & 3]); a = d; d = c; c = b; b = t; }
    a = (a + aa) | 0; b = (b + bb) | 0; c = (c + cc) | 0; d = (d + dd) | 0;
  }
  const out = Buffer.alloc(16);
  [a, b, c, d].forEach((v, i) => out.writeInt32LE(v, i * 4));
  return out;
}

/** RC4 (échange de clé de session NTLM uniquement). */
export function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

export const hmacMd5 = (key, ...parts) => { const h = createHmac('md5', key); for (const p of parts) h.update(p); return h.digest(); };
export const hmacSha256 = (key, ...parts) => { const h = createHmac('sha256', key); for (const p of parts) h.update(p); return h.digest(); };
export const utf16 = (s) => Buffer.from(String(s), 'utf16le');
export const ntHash = (password) => md4(utf16(password));

/** Clé de réponse NTLMv2 : HMAC-MD5(NTHash, UTF-16LE(MAJUSCULES(utilisateur) + domaine)). */
export const ntowfv2 = (hash, user, domain) => hmacMd5(hash, utf16(String(user).toUpperCase() + String(domain ?? '')));

/**
 * Vérifie une réponse NTLMv2 (`ntResponse` = NTProofStr(16) + blob). Retourne la clé de session de base, ou `null`.
 */
export function verifyNtlmV2({ hash, user, domain, serverChallenge, ntResponse }) {
  if (!Buffer.isBuffer(ntResponse) || ntResponse.length < 24 + 16) return null;
  const key = ntowfv2(hash, user, domain);
  const proof = ntResponse.subarray(0, 16);
  const expected = hmacMd5(key, serverChallenge, ntResponse.subarray(16));
  if (!timingSafeEqual(proof, expected)) return null;
  return hmacMd5(key, proof);
}

const dbl = (b) => {
  const out = Buffer.alloc(16);
  let carry = 0;
  for (let i = 15; i >= 0; i--) { out[i] = ((b[i] << 1) | carry) & 255; carry = b[i] >> 7; }
  if (b[0] & 0x80) out[15] ^= 0x87;
  return out;
};

/** AES-128-CMAC (RFC 4493) : signature SMB 3.x. */
export function aesCmac(key, message) {
  const ecb = (block) => { const c = createCipheriv('aes-128-ecb', key, null); c.setAutoPadding(false); return Buffer.concat([c.update(block), c.final()]); };
  const k1 = dbl(ecb(Buffer.alloc(16))); const k2 = dbl(k1);
  const n = Math.max(1, Math.ceil(message.length / 16));
  const complete = message.length > 0 && message.length % 16 === 0;
  const last = Buffer.alloc(16);
  if (complete) { message.copy(last, 0, (n - 1) * 16); for (let i = 0; i < 16; i++) last[i] ^= k1[i]; }
  else { const rest = message.subarray((n - 1) * 16); rest.copy(last); last[rest.length] = 0x80; for (let i = 0; i < 16; i++) last[i] ^= k2[i]; }
  let x = Buffer.alloc(16);
  for (let i = 0; i < n - 1; i++) { const y = Buffer.from(x); for (let j = 0; j < 16; j++) y[j] ^= message[i * 16 + j]; x = ecb(y); }
  for (let j = 0; j < 16; j++) last[j] ^= x[j];
  return ecb(last);
}

/** KDF en mode compteur (SP 800-108, HMAC-SHA256) des clés SMB 3.x ; 128 bits. */
export const smb3Kdf = (sessionKey, label, context) => hmacSha256(sessionKey, Buffer.from([0, 0, 0, 1]), label, Buffer.from([0]), context, Buffer.from([0, 0, 0, 0x80])).subarray(0, 16);
