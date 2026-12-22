import { test } from 'node:test';
import assert from 'node:assert/strict';
import { md4, rc4, aesCmac, ntHash, ntowfv2, hmacMd5, verifyNtlmV2 } from './crypto.js';

const hex = (b) => b.toString('hex');

test('MD4 : vecteurs RFC 1320', () => {
  assert.equal(hex(md4('')), '31d6cfe0d16ae931b73c59d7e0c089c0');
  assert.equal(hex(md4('a')), 'bde52cb31de33e46245e05fbdbd6fb24');
  assert.equal(hex(md4('abc')), 'a448017aaf21d8525fc10ae87aa6729d');
  assert.equal(hex(md4('message digest')), 'd9130a8164549fe818874806e1c7014b');
  assert.equal(hex(md4('12345678901234567890123456789012345678901234567890123456789012345678901234567890')), 'e33b4ddc9c38f2199c3e7b164fcc0536');
});

test('AES-CMAC : vecteurs RFC 4493', () => {
  const key = Buffer.from('2b7e151628aed2a6abf7158809cf4f3c', 'hex');
  assert.equal(hex(aesCmac(key, Buffer.alloc(0))), 'bb1d6929e95937287fa37d129b756746');
  assert.equal(hex(aesCmac(key, Buffer.from('6bc1bee22e409f96e93d7e117393172a', 'hex'))), '070a16b46b4d4144f79bdd9dd04a287c');
  const m40 = Buffer.from('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411', 'hex');
  assert.equal(hex(aesCmac(key, m40)), 'dfa66747de9ae63030ca32611497c827');
});

test('RC4 : vecteur connu', () => {
  assert.equal(hex(rc4(Buffer.from('Key'), Buffer.from('Plaintext'))), 'bbf316e8d940af0ad3');
});

test('NTLMv2 : vecteurs MS-NLMP §4.2.4 (User / Domain / Password)', () => {
  const h = ntHash('Password');
  assert.equal(hex(h), 'a4f49c406510bdcab6824ee7c30fd852');
  const key = ntowfv2(h, 'User', 'Domain');
  assert.equal(hex(key), '0c868a403bfd7a93a3001ef22ef02e3f');
  const serverChallenge = Buffer.from('0123456789abcdef', 'hex');
  const blob = Buffer.concat([Buffer.from('0101000000000000', 'hex'), Buffer.alloc(8, 1), Buffer.alloc(12, 2)]);
  const proof = hmacMd5(key, serverChallenge, blob);
  const ok = verifyNtlmV2({ hash: h, user: 'User', domain: 'Domain', serverChallenge, ntResponse: Buffer.concat([proof, blob]) });
  assert.equal(hex(ok), hex(hmacMd5(key, proof)), 'clé de session de base = HMAC(ResponseKeyNT, NTProofStr)');
  assert.equal(verifyNtlmV2({ hash: ntHash('autre'), user: 'User', domain: 'Domain', serverChallenge, ntResponse: Buffer.concat([proof, blob]) }), null);
  assert.equal(verifyNtlmV2({ hash: h, user: 'User', domain: 'Domain', serverChallenge: Buffer.alloc(8), ntResponse: Buffer.concat([proof, blob]) }), null, 'défi différent');
});
