/**
 * Hash NT (MD4 du mot de passe en UTF-16LE), en JavaScript pur : OpenSSL 3 n'a plus MD4.
 * Écrit sur la fiche utilisateur par « Mon profil » (jamais relu par une API) ; consommé par les modules via `ctx.users.getNtHash`.
 * Le cœur ne peut pas importer un module : cette primitive est volontairement dupliquée de smb-server (testée à l'identique).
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

export const ntHash = (password) => md4(Buffer.from(String(password), 'utf16le'));
