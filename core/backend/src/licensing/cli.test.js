import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicKey, createPrivateKey } from 'node:crypto';
import { verifyLicenseKey } from './format.js';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../scripts-private/generate-license.js');
const HAS_CLI = existsSync(CLI); // sous-module privé : absent des clones publics
const run = (...args) => execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('CLI éditeur : init-keys (0600) → génération → clé acceptée par le vérificateur du produit', { skip: !HAS_CLI && 'sous-module scripts-private absent' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lic-'));
  const key = path.join(dir, 'sub', 'priv.pem');
  const out = path.join(dir, 'license.txt');
  assert.match(run('--init-keys', '--key', key), /BEGIN PUBLIC KEY/);
  assert.equal(statSync(key).mode & 0o777, 0o600);
  assert.throws(() => run('--init-keys', '--key', key), /existe déjà/);
  run('--client', 'Ordi-Logic — Interne', '--tier', 'enterprise', '--instances', '-1', '--perpetual', '--key', key, '--out', out);
  const licence = readFileSync(out, 'utf8').trim();
  const p = verifyLicenseKey(licence, createPublicKey(createPrivateKey(readFileSync(key))));
  assert.deepEqual([p.tier, p.maxInstances, p.expiresAt, p.licensedTo], ['enterprise', -1, null, 'Ordi-Logic — Interne']);
  assert.equal(p.features.length, 10);
  assert.throws(() => run('--client', 'X', '--tier', 'pro', '--key', key), /--months/);
  assert.throws(() => run('--client', 'X', '--months', '1', '--features', 'bogus', '--key', key), /inconnue/);
});
