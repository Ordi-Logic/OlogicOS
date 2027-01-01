import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32Encode, base32Decode, generateSecret, hotp, verifyTotp, otpauthUri, generateBackupCodes, hashBackupCode, isBackupCodeShape } from './totp.js';

// Vecteurs RFC 4226 (secret "12345678901234567890") et RFC 6238 (SHA-1, 8 chiffres tronqués à 6).
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('HOTP : vecteurs RFC 4226', () => {
  const key = Buffer.from('12345678901234567890');
  assert.deepEqual([0, 1, 2, 3].map((c) => hotp(key, c)), ['755224', '287082', '359152', '969429']);
});

test('TOTP : vecteurs RFC 6238 (SHA-1)', () => {
  const at = (s) => verifyTotp(RFC_SECRET, { 59: '287082', 1111111109: '081804', 1234567890: '005924' }[s], { now: s * 1000 });
  assert.equal(at(59), 1);
  assert.equal(at(1111111109), Math.floor(1111111109 / 30));
  assert.equal(at(1234567890), Math.floor(1234567890 / 30));
});

test('TOTP : tolérance ±1 pas, rejet au-delà, anti-rejeu', () => {
  const now = 1_700_000_000_000; const step = Math.floor(now / 30000);
  const key = base32Decode(RFC_SECRET);
  assert.equal(verifyTotp(RFC_SECRET, hotp(key, step - 1), { now }), step - 1);
  assert.equal(verifyTotp(RFC_SECRET, hotp(key, step + 1), { now }), step + 1);
  assert.equal(verifyTotp(RFC_SECRET, hotp(key, step - 2), { now }), null);
  assert.equal(verifyTotp(RFC_SECRET, hotp(key, step), { now, lastStep: step }), null);
  assert.equal(verifyTotp(RFC_SECRET, 'abcdef', { now }), null);
  assert.equal(verifyTotp(RFC_SECRET, '12345', { now }), null);
});

test('Base32 : aller-retour et secret de 20 octets', () => {
  const s = generateSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(s).length, 20);
});

test('URI otpauth', () => {
  const u = otpauthUri('a@b.c', 'ABC');
  assert.ok(u.startsWith('otpauth://totp/OlogicOS:a%40b.c?secret=ABC&issuer=OlogicOS'));
});

test('codes de secours : 8 uniques XXXX-XXXX, hash insensible à la casse et au tiret', () => {
  const codes = generateBackupCodes();
  assert.equal(new Set(codes).size, 8);
  for (const c of codes) { assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/); assert.ok(isBackupCodeShape(c)); }
  assert.equal(hashBackupCode(codes[0]), hashBackupCode(codes[0].toLowerCase().replace('-', '')));
  assert.equal(isBackupCodeShape('123456'), false);
});

test('HOTP : SHA-1, SHA-256 et SHA-512 sur 8 chiffres (vecteurs RFC 6238, T = 59 s)', () => {
  const seed = (n) => Buffer.from('1234567890'.repeat(7).slice(0, n));
  const cases = [['SHA1', 20, '94287082'], ['SHA256', 32, '46119246'], ['SHA512', 64, '90693936']];
  for (const [algorithm, n, code] of cases) assert.equal(hotp(seed(n), 1, { algorithm, digits: 8 }), code, algorithm);
});
