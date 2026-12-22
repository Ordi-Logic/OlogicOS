import { randomBytes } from 'node:crypto';
import { utf16, verifyNtlmV2, rc4 } from './crypto.js';

const SIG = Buffer.from('NTLMSSP\0', 'latin1');
export const FLAGS = {
  UNICODE: 0x1, REQUEST_TARGET: 0x4, NTLM: 0x200, ALWAYS_SIGN: 0x8000, TARGET_TYPE_SERVER: 0x20000,
  EXTENDED_SESSIONSECURITY: 0x80000, TARGET_INFO: 0x800000, VERSION: 0x2000000, B128: 0x20000000, KEY_EXCH: 0x40000000,
};

/** Isole le jeton NTLMSSP d'un tampon de sécurité SMB (brut ou emballé dans SPNEGO). `null` si absent. */
export function findNtlm(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  const i = buf.indexOf(SIG);
  return i >= 0 ? buf.subarray(i) : null;
}

export function messageType(tok) {
  return tok && tok.length >= 12 && tok.subarray(0, 8).equals(SIG) ? tok.readUInt32LE(8) : 0;
}

const field = (tok, at) => {
  if (tok.length < at + 8) return Buffer.alloc(0);
  const len = tok.readUInt16LE(at); const off = tok.readUInt32LE(at + 4);
  if (off + len > tok.length) throw new Error('NTLM_FIELD');
  return tok.subarray(off, off + len);
};

/** Message 2 (CHALLENGE) : défi serveur aléatoire de 8 octets, nom de serveur/domaine en informations de cible. */
export function buildChallenge({ serverName, domain }) {
  const challenge = randomBytes(8);
  const av = (id, value) => { const v = utf16(value); const h = Buffer.alloc(4); h.writeUInt16LE(id, 0); h.writeUInt16LE(v.length, 2); return Buffer.concat([h, v]); };
  const targetInfo = Buffer.concat([av(2, domain), av(1, serverName), Buffer.alloc(4)]); // NbDomain, NbComputer, EOL
  const target = utf16(serverName);
  const head = Buffer.alloc(56);
  SIG.copy(head, 0); head.writeUInt32LE(2, 8);
  head.writeUInt16LE(target.length, 12); head.writeUInt16LE(target.length, 14); head.writeUInt32LE(56, 16);
  const flags = FLAGS.UNICODE | FLAGS.REQUEST_TARGET | FLAGS.NTLM | FLAGS.ALWAYS_SIGN | FLAGS.TARGET_TYPE_SERVER | FLAGS.EXTENDED_SESSIONSECURITY | FLAGS.TARGET_INFO | FLAGS.VERSION | FLAGS.B128;
  head.writeUInt32LE(flags >>> 0, 20);
  challenge.copy(head, 24);
  head.writeUInt16LE(targetInfo.length, 40); head.writeUInt16LE(targetInfo.length, 42); head.writeUInt32LE(56 + target.length, 44);
  head[48] = 10; head[49] = 0; head.writeUInt16LE(14393, 50); head[55] = 15; // version factice (NTLMSSP revision 15)
  return { challenge, token: Buffer.concat([head, target, targetInfo]) };
}

/** Message 3 (AUTHENTICATE) décodé ; lève `NTLM_FIELD` si une zone sort du message. */
export function parseAuthenticate(tok) {
  if (messageType(tok) !== 3 || tok.length < 64) throw new Error('NTLM_BAD');
  const flags = tok.readUInt32LE(60);
  const text = (b) => b.toString(flags & FLAGS.UNICODE ? 'utf16le' : 'latin1');
  return { lm: field(tok, 12), nt: field(tok, 20), domain: text(field(tok, 28)), user: text(field(tok, 36)), workstation: text(field(tok, 44)), sessionKey: field(tok, 52), flags };
}

/** Anonyme : aucun utilisateur et aucune réponse NT. */
export const isAnonymous = (a) => a.user === '' && a.nt.length === 0;

/**
 * Vérifie un message 3 contre un hash NT. Retourne la clé de session exportée (16 octets) ou `null` si la preuve est fausse.
 * NTLMv1 (réponse NT de 24 octets) est refusé : il serait rejouable par force brute.
 */
export function verifyAuthenticate(a, { hash, challenge }) {
  const base = verifyNtlmV2({ hash, user: a.user, domain: a.domain, serverChallenge: challenge, ntResponse: a.nt });
  if (!base) return null;
  if (a.flags & FLAGS.KEY_EXCH && a.sessionKey.length === 16) return rc4(base, a.sessionKey);
  return base;
}
