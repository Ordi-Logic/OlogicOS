import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCrypto, isEncrypted } from './index.js';

const K1 = 'a'.repeat(64);
const K2 = 'b'.repeat(64);

test('aller-retour chiffrement/déchiffrement', () => {
  const c = createCrypto({ masterKey: K1 });
  const p = c.encrypt('s3cret é€');
  assert.ok(isEncrypted(p));
  assert.equal(p.v, 'k1');
  assert.equal(c.decrypt(p), 's3cret é€');
});

test('IV différent à chaque chiffrement', () => {
  const c = createCrypto({ masterKey: K1 });
  assert.notEqual(c.encrypt('x').iv, c.encrypt('x').iv);
});

test('altération du chiffré ou du tag détectée', () => {
  const c = createCrypto({ masterKey: K1 });
  const p = c.encrypt('hello');
  const ct = Buffer.from(p.ct, 'base64');
  ct[0] ^= 1;
  assert.throws(() => c.decrypt({ ...p, ct: ct.toString('base64') }));
  const tag = Buffer.from(p.tag, 'base64');
  tag[0] ^= 1;
  assert.throws(() => c.decrypt({ ...p, tag: tag.toString('base64') }));
});

test('AAD : un secret déplacé ne se déchiffre pas', () => {
  const c = createCrypto({ masterKey: K1 });
  const p = c.encrypt('tok', 'mod:inst1:apiToken');
  assert.equal(c.decrypt(p, 'mod:inst1:apiToken'), 'tok');
  assert.throws(() => c.decrypt(p, 'mod:inst2:apiToken'));
  assert.throws(() => c.decrypt(p));
});

test('rotation : ancienne clé lisible, rechiffrement avec la nouvelle', () => {
  const old = createCrypto({ masterKey: K1, masterKeyId: 'k1' });
  const p = old.encrypt('data', 'ctx');
  const rotated = createCrypto({ masterKey: K2, masterKeyId: 'k2', oldKeys: `k1:${K1}` });
  assert.equal(rotated.decrypt(p, 'ctx'), 'data');
  const p2 = rotated.reencrypt(p, 'ctx');
  assert.equal(p2.v, 'k2');
  assert.equal(rotated.decrypt(p2, 'ctx'), 'data');
  // Sans l'ancienne clé : échec explicite
  assert.throws(() => createCrypto({ masterKey: K2, masterKeyId: 'k2' }).decrypt(p, 'ctx'), /inconnue/);
});

test('clé invalide refusée', () => {
  assert.throws(() => createCrypto({ masterKey: 'trop-court' }), /invalide/);
  assert.throws(() => createCrypto({ masterKey: '' }), /manquante/);
});
