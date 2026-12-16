// Vecteurs officiels MS-NLMP §4.2.4 (NTLMv2) et RFC 1320 (MD4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { md4, rc4, ntowfv2, computeV2, splitAccount, negotiateMessage, authenticateMessage } from './ntlm.js';

const hex = (s) => Buffer.from(s, 'hex');

test('MD4 : vecteurs RFC 1320', () => {
  assert.equal(md4(Buffer.from('')).toString('hex'), '31d6cfe0d16ae931b73c59d7e0c089c0');
  assert.equal(md4(Buffer.from('abc')).toString('hex'), 'a448017aaf21d8525fc10ae87aa6729d');
  assert.equal(md4(Buffer.from('12345678901234567890123456789012345678901234567890123456789012345678901234567890')).toString('hex'), 'e33b4ddc9c38f2199c3e7b164fcc0536');
});

test('NTLMv2 : vecteurs MS-NLMP 4.2.4', () => {
  assert.equal(ntowfv2('Password', 'User', 'Domain').toString('hex'), '0c868a403bfd7a93a3001ef22ef02e3f');
  const targetInfo = hex('02000c0044006f006d00610069006e0001000c005300650072007600650072000000' + '0000');
  const r = computeV2({ password: 'Password', user: 'User', domain: 'Domain', serverChallenge: hex('0123456789abcdef'), clientChallenge: hex('aaaaaaaaaaaaaaaa'), time: Buffer.alloc(8), targetInfo });
  assert.equal(r.ntResponse.subarray(0, 16).toString('hex'), '68cd0ab851e51c96aabc927bebef6a1c');
  assert.equal(r.lmResponse.toString('hex'), '86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
  assert.equal(r.sessionBaseKey.toString('hex'), '8de40ccadbc14a82f15cb0ad0de95ca3');
  assert.equal(rc4(r.sessionBaseKey, Buffer.alloc(16, 0x55)).toString('hex'), 'c5dad2544fc9799094ce1ce90bc9d03e');
});

test('comptes : domaine\\user, .\\user, UPN', () => {
  assert.deepEqual(splitAccount('CORP\\svc'), { domain: 'CORP', user: 'svc' });
  assert.deepEqual(splitAccount('.\\svc_ologicos'), { domain: '', user: 'svc_ologicos' });
  assert.deepEqual(splitAccount('svc@corp.local'), { domain: '', user: 'svc@corp.local' });
});

test('le message type 3 ne contient pas le mot de passe', () => {
  const challenge = Buffer.alloc(48);
  challenge.write('NTLMSSP\0', 'latin1'); challenge.writeUInt32LE(2, 8); challenge.writeUInt32LE(0xe2898215, 20); challenge.writeUInt32LE(48, 44);
  const m = authenticateMessage({ negotiate: negotiateMessage(), challenge, username: 'svc', password: 'Sup3r-Secret!' });
  assert.equal(m.includes(Buffer.from('Sup3r-Secret!', 'utf16le')), false);
  assert.equal(m.includes(Buffer.from('Sup3r-Secret!')), false);
  assert.throws(() => authenticateMessage({ negotiate: negotiateMessage(), challenge: Buffer.from('nope'), username: 'a', password: 'b' }), { code: 'PROTOCOL' });
});
