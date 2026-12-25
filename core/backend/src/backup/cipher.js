// Chiffrement en flux d'une archive par phrase de passe : clé scrypt, AES-256-GCM par blocs numérotés.
// En-tête : "OLBK1\n" | log2(N) | r | p | sel(16). Puis des blocs : longueur(4) | dernier(1) | chiffré | tag(16).
// Le numéro de bloc sert d'IV, l'en-tête et le drapeau « dernier » sont authentifiés : un bloc déplacé, modifié ou manquant est refusé.
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const MAGIC = Buffer.from('OLBK1\n');
const HEADER_LEN = MAGIC.length + 3 + 16;
const CHUNK = 1 << 20;
const TAG = 16;
const KDF = { logN: 17, r: 8, p: 1 };
export const MIN_PASSPHRASE = 12;

export class BackupError extends Error {
  constructor(code, statusCode = 400) { super(code); this.name = 'BackupError'; this.code = code; this.statusCode = statusCode; }
}

const derive = (passphrase, salt, { logN, r, p }) => scrypt(String(passphrase).normalize('NFKC'), salt, 32, { N: 2 ** logN, r, p, maxmem: 512 * 1024 * 1024 });

const ivFor = (n) => { const iv = Buffer.alloc(12); iv.writeBigUInt64BE(BigInt(n), 4); return iv; };
const aadFor = (header, final) => Buffer.concat([header, Buffer.from([final])]);

export const encryptWith = (passphrase) => async function* encrypt(source) {
  if (String(passphrase ?? '').length < MIN_PASSPHRASE) throw new BackupError('WEAK_PASSPHRASE');
  const salt = randomBytes(16);
  const header = Buffer.concat([MAGIC, Buffer.from([KDF.logN, KDF.r, KDF.p]), salt]);
  const key = await derive(passphrase, salt, KDF);
  yield header;
  let n = 0; let pending = []; let size = 0;
  const frame = (plain, final) => {
    const c = createCipheriv('aes-256-gcm', key, ivFor(n++));
    c.setAAD(aadFor(header, final));
    const ct = Buffer.concat([c.update(plain), c.final()]);
    const head = Buffer.alloc(5); head.writeUInt32BE(ct.length, 0); head[4] = final;
    return Buffer.concat([head, ct, c.getAuthTag()]);
  };
  for await (const data of source) {
    pending.push(data); size += data.length;
    if (size < CHUNK) continue;
    let all = Buffer.concat(pending);
    while (all.length >= CHUNK) { yield frame(all.subarray(0, CHUNK), 0); all = all.subarray(CHUNK); }
    pending = [all]; size = all.length;
  }
  yield frame(Buffer.concat(pending), 1);
};

export const decryptWith = (passphrase) => async function* decrypt(source) {
  let buf = Buffer.alloc(0); let header = null; let key = null; let n = 0; let done = false;
  for await (const data of source) {
    buf = Buffer.concat([buf, data]);
    if (!header) {
      if (buf.length < HEADER_LEN) continue;
      header = Buffer.from(buf.subarray(0, HEADER_LEN)); buf = buf.subarray(HEADER_LEN);
      const [logN, r, p] = header.subarray(MAGIC.length, MAGIC.length + 3);
      // Paramètres bornés : un fichier forgé ne doit pas pouvoir épuiser la mémoire.
      if (!header.subarray(0, MAGIC.length).equals(MAGIC) || logN < 10 || logN > 18 || r < 1 || r > 8 || p < 1 || p > 2) throw new BackupError('BAD_FORMAT');
      key = await derive(passphrase ?? '', header.subarray(MAGIC.length + 3), { logN, r, p });
    }
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(0); const final = buf[4];
      if (done || len > CHUNK || final > 1) throw new BackupError('CORRUPT');
      if (buf.length < 5 + len + TAG) break;
      const d = createDecipheriv('aes-256-gcm', key, ivFor(n));
      d.setAAD(aadFor(header, final));
      d.setAuthTag(buf.subarray(5 + len, 5 + len + TAG));
      let plain;
      try { plain = Buffer.concat([d.update(buf.subarray(5, 5 + len)), d.final()]); }
      catch { throw new BackupError(n === 0 ? 'BAD_PASSPHRASE' : 'CORRUPT'); }
      n++; done = final === 1; buf = buf.subarray(5 + len + TAG);
      yield plain;
    }
  }
  if (!header) throw new BackupError('BAD_FORMAT');
  if (!done || buf.length) throw new BackupError('TRUNCATED');
};
