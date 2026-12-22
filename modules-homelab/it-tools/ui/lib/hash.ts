import { md5, sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

// Implémentations JS : `crypto.subtle` n'existe pas en HTTP simple sur une IP LAN, et ne fait pas MD5.
export function hashAll(text: string) {
  const b = utf8ToBytes(text);
  return { MD5: bytesToHex(md5(b)), 'SHA-1': bytesToHex(sha1(b)), 'SHA-256': bytesToHex(sha256(b)), 'SHA-512': bytesToHex(sha512(b)) };
}
