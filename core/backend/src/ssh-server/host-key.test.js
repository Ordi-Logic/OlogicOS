import { test } from 'node:test';
import assert from 'node:assert/strict';
import ssh2 from 'ssh2';
import { generateHostKey, fingerprint } from './index.js';

test("clé d'hôte : toujours lisible, y compris quand la clé publique commence par un octet nul (1 cas sur 256)", () => {
  let leadingZero = false;
  // Tirage jusqu'au cas limite ; ne pas l'atteindre en 20 000 essais a une probabilité inférieure à 1e-33.
  for (let i = 0; i < 20_000 && !leadingZero; i++) {
    const pem = generateHostKey();
    const key = ssh2.utils.parseKey(pem);
    assert.ok(!(key instanceof Error), key.message);
    assert.equal(key.type, 'ssh-ed25519');
    const pub = key.getPublicSSH().subarray(-32);
    assert.equal(key.getPublicSSH().length, 51);
    leadingZero = pub[0] === 0;
    if (leadingZero) {
      const data = Buffer.from('ologicos');
      assert.equal(key.verify(data, key.sign(data)), true);
      assert.match(fingerprint(pem), /^SHA256:/);
    }
  }
  assert.ok(leadingZero);
});
