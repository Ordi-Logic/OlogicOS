import { test } from 'node:test';
import assert from 'node:assert/strict';
import { md4, ntHash } from './nthash.js';

test('MD4 : vecteurs RFC 1320', () => {
  assert.equal(md4(Buffer.from('')).toString('hex'), '31d6cfe0d16ae931b73c59d7e0c089c0');
  assert.equal(md4(Buffer.from('abc')).toString('hex'), 'a448017aaf21d8525fc10ae87aa6729d');
  assert.equal(md4(Buffer.from('message digest')).toString('hex'), 'd9130a8164549fe818874806e1c7014b');
});

test('hash NT : valeurs identiques à celles du moteur SMB (smb-server, mêmes vecteurs)', () => {
  assert.equal(ntHash('password').toString('hex'), '8846f7eaee8fb117ad06bdd830b7586c');
  assert.equal(ntHash('Été-2026!').toString('hex'), '1e763b179f1a9b19ee660f3375627266');
  assert.equal(ntHash('a'.repeat(200)).toString('hex'), 'a29c0d94604069b7cd6882bcc5b19d42');
});
