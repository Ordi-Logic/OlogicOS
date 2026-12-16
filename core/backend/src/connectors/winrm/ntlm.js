// NTLMv2 client (MS-NLMP), pur JS. MD4 et RC4 sont implémentés ici : OpenSSL 3 ne les fournit plus par défaut.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { ConnectorError } from '../errors.js';

export function md4(input) {
  const len = input.length;
  const padded = Buffer.alloc((((len + 8) >> 6) + 1) << 6);
  input.copy(padded);
  padded[len] = 0x80;
  padded.writeBigUInt64LE(BigInt(len) * 8n, padded.length - 8);
  let a = 0x67452301; let b = 0xefcdab89; let c = 0x98badcfe; let d = 0x10325476;
  const rol = (x, s) => (x << s) | (x >>> (32 - s));
  const x = new Int32Array(16);
  const rounds = [
    { f: (X, Y, Z) => (X & Y) | (~X & Z), add: 0, order: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], s: [3, 7, 11, 19] },
    { f: (X, Y, Z) => (X & Y) | (X & Z) | (Y & Z), add: 0x5a827999, order: [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15], s: [3, 5, 9, 13] },
    { f: (X, Y, Z) => X ^ Y ^ Z, add: 0x6ed9eba1, order: [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15], s: [3, 9, 11, 15] },
  ];
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) x[i] = padded.readInt32LE(off + i * 4);
    let [A, B, C, D] = [a, b, c, d];
    for (const r of rounds) {
      for (let i = 0; i < 16; i++) {
        const t = rol((A + r.f(B, C, D) + x[r.order[i]] + r.add) | 0, r.s[i & 3]);
        [A, B, C, D] = [D, t, B, C];
      }
    }
    a = (a + A) | 0; b = (b + B) | 0; c = (c + C) | 0; d = (d + D) | 0;
  }
  const out = Buffer.alloc(16);
  [a, b, c, d].forEach((v, i) => out.writeInt32LE(v, i * 4));
  return out;
}

export function rc4(key, data) {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const SIG = Buffer.from('NTLMSSP\0', 'latin1');
const hmac = (key, ...parts) => { const h = createHmac('md5', key); for (const p of parts) h.update(p); return h.digest(); };
const utf16 = (s) => Buffer.from(s, 'utf16le');
const VERSION = Buffer.from([10, 0, 0x61, 0x4a, 0, 0, 0, 15]);
const F = {
  UNICODE: 0x1, REQUEST_TARGET: 0x4, SIGN: 0x10, NTLM: 0x200, ALWAYS_SIGN: 0x8000, EXTENDED_SESSIONSECURITY: 0x80000,
  TARGET_INFO: 0x800000, VERSION: 0x2000000, K128: 0x20000000, KEY_EXCH: 0x40000000, K56: 0x80000000,
};
const CLIENT_FLAGS = Object.values(F).reduce((acc, f) => (acc | f) >>> 0, 0);
const AV = { EOL: 0, FLAGS: 6, TIMESTAMP: 7, TARGET_NAME: 9, CHANNEL_BINDINGS: 10 };

/** `DOMAINE\user` → { domain, user } ; `.\user`, `user` et `user@domaine` → domaine vide. */
export function splitAccount(username) {
  const i = username.indexOf('\\');
  if (i < 0) return { domain: '', user: username };
  const domain = username.slice(0, i);
  return { domain: domain === '.' ? '' : domain, user: username.slice(i + 1) };
}

export const ntowfv2 = (password, user, domain) => hmac(md4(utf16(password)), utf16(user.toUpperCase() + domain));

export function negotiateMessage() {
  const m = Buffer.alloc(40);
  SIG.copy(m);
  m.writeUInt32LE(1, 8);
  m.writeUInt32LE(CLIENT_FLAGS, 12);
  m.writeUInt32LE(40, 20); m.writeUInt32LE(40, 28); // domaine et poste vides
  VERSION.copy(m, 32);
  return m;
}

export function parseChallenge(msg) {
  if (msg.length < 48 || !msg.subarray(0, 8).equals(SIG) || msg.readUInt32LE(8) !== 2) throw new ConnectorError('PROTOCOL', 'défi NTLM invalide');
  const len = msg.readUInt16LE(40); const off = msg.readUInt32LE(44);
  if (off + len > msg.length) throw new ConnectorError('PROTOCOL', 'défi NTLM tronqué');
  return { flags: msg.readUInt32LE(20), serverChallenge: msg.subarray(24, 32), targetInfo: msg.subarray(off, off + len) };
}

function parseAvPairs(buf) {
  const out = [];
  for (let o = 0; o + 4 <= buf.length;) {
    const id = buf.readUInt16LE(o); const len = buf.readUInt16LE(o + 2);
    if (id === AV.EOL) break;
    if (o + 4 + len > buf.length) throw new ConnectorError('PROTOCOL', 'AV_PAIR NTLM tronqué');
    out.push({ id, value: buf.subarray(o + 4, o + 4 + len) });
    o += 4 + len;
  }
  return out;
}

function encodeAvPairs(pairs) {
  return Buffer.concat([...pairs.flatMap(({ id, value }) => {
    const h = Buffer.alloc(4); h.writeUInt16LE(id, 0); h.writeUInt16LE(value.length, 2);
    return [h, value];
  }), Buffer.alloc(4)]);
}

/** Empreinte `tls-server-end-point` (RFC 5929) au format attendu par MsvAvChannelBindings. */
export function channelBindingHash(certHash) {
  const app = Buffer.concat([Buffer.from('tls-server-end-point:', 'latin1'), certHash]);
  const head = Buffer.alloc(20); head.writeUInt32LE(app.length, 16);
  return createHash('md5').update(head).update(app).digest();
}

export function computeV2({ password, user, domain, serverChallenge, clientChallenge, time, targetInfo }) {
  const key = ntowfv2(password, user, domain);
  const temp = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), time, clientChallenge, Buffer.alloc(4), targetInfo, Buffer.alloc(4)]);
  const proof = hmac(key, serverChallenge, temp);
  return {
    ntResponse: Buffer.concat([proof, temp]),
    lmResponse: Buffer.concat([hmac(key, serverChallenge, clientChallenge), clientChallenge]),
    sessionBaseKey: hmac(key, proof),
  };
}

/** Message AUTHENTICATE (type 3) avec MIC. `certHash` : empreinte du certificat TLS du serveur (channel binding), ou null. */
export function authenticateMessage({ negotiate, challenge, username, password, certHash = null, random = randomBytes, now = Date.now() }) {
  const { flags: serverFlags, serverChallenge, targetInfo } = parseChallenge(challenge);
  const { domain, user } = splitAccount(username);
  const pairs = parseAvPairs(targetInfo);
  const stamp = pairs.find((p) => p.id === AV.TIMESTAMP);
  let time;
  if (stamp) time = stamp.value;
  else { time = Buffer.alloc(8); time.writeBigUInt64LE((BigInt(now) + 11644473600000n) * 10000n); }
  const out = pairs.filter((p) => ![AV.FLAGS, AV.CHANNEL_BINDINGS].includes(p.id));
  const micFlag = Buffer.alloc(4); micFlag.writeUInt32LE(2);
  out.push({ id: AV.FLAGS, value: micFlag });
  out.push({ id: AV.CHANNEL_BINDINGS, value: certHash ? channelBindingHash(certHash) : Buffer.alloc(16) });
  const v2 = computeV2({ password, user, domain, serverChallenge, clientChallenge: random(8), time, targetInfo: encodeAvPairs(out) });
  const lm = stamp ? Buffer.alloc(24) : v2.lmResponse;
  const flags = (CLIENT_FLAGS & serverFlags) >>> 0;
  const keyExch = (flags & F.KEY_EXCH) !== 0;
  const exported = keyExch ? random(16) : v2.sessionBaseKey;
  const encKey = keyExch ? rc4(v2.sessionBaseKey, exported) : Buffer.alloc(0);

  const fields = [lm, v2.ntResponse, utf16(domain), utf16(user), Buffer.alloc(0), encKey];
  const head = Buffer.alloc(88);
  SIG.copy(head);
  head.writeUInt32LE(3, 8);
  let off = 88;
  fields.forEach((f, i) => {
    head.writeUInt16LE(f.length, 12 + i * 8); head.writeUInt16LE(f.length, 14 + i * 8); head.writeUInt32LE(off, 16 + i * 8);
    off += f.length;
  });
  head.writeUInt32LE(flags, 60);
  VERSION.copy(head, 64);
  const msg = Buffer.concat([head, ...fields]);
  hmac(exported, negotiate, challenge, msg).copy(msg, 72);
  return msg;
}
