// Certificat du canal satellite : auto-signé en Node pur, persistant, renouvelé si besoin, empreinte stable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureSatelliteCert, fingerprintOf, generateSelfSigned, normalizeFingerprint } from './tls.js';
import { loadConfig, checkConfig } from '../config/env.js';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'tls-'));

test('certificat auto-signé valide, SAN couvrant l\'hôte public, clé en 0600, réutilisé au redémarrage', (t) => {
  const dir = tmp(); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = ensureSatelliteCert({ dataDir: dir, publicHost: 'master.example.com' });
  const x = new X509Certificate(a.cert);
  assert.ok(x.verify(x.publicKey)); assert.ok(x.checkHost('master.example.com')); assert.ok(x.checkIP('127.0.0.1'));
  assert.equal(statSync(path.join(dir, 'secrets', 'satellite-tls.key')).mode & 0o777, 0o600);
  const b = ensureSatelliteCert({ dataDir: dir, publicHost: 'master.example.com' });
  assert.equal(b.fingerprint, a.fingerprint); // empreinte stable
  assert.match(a.fingerprint, /^sha256:[0-9a-f]{64}$/);
  // Un nouvel hôte public non couvert régénère le certificat (l'empreinte change).
  assert.notEqual(ensureSatelliteCert({ dataDir: dir, publicHost: 'autre.example.com' }).fingerprint, a.fingerprint);
});

test('certificat proche de l\'expiration régénéré ; certificat fourni utilisé tel quel', (t) => {
  const dir = tmp(); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = ensureSatelliteCert({ dataDir: dir, now: new Date(Date.now() - 3640 * 86_400_000) }); // expire dans ~10 jours
  assert.notEqual(ensureSatelliteCert({ dataDir: dir }).fingerprint, old.fingerprint);
  const g = generateSelfSigned({ hosts: ['x.test'] });
  writeFileSync(path.join(dir, 'c.pem'), g.cert); writeFileSync(path.join(dir, 'k.pem'), g.key);
  const p = ensureSatelliteCert({ dataDir: dir, certPath: path.join(dir, 'c.pem'), keyPath: path.join(dir, 'k.pem') });
  assert.equal(p.fingerprint, fingerprintOf(g.cert)); assert.equal(p.provided, true);
  assert.throws(() => ensureSatelliteCert({ certPath: path.join(dir, 'c.pem') }), /vont ensemble/);
});

test('empreinte normalisée ; port satellite distinct du port web', () => {
  assert.equal(normalizeFingerprint(`SHA256:${'AB:'.repeat(31)}AB`), `sha256:${'ab'.repeat(32)}`);
  assert.equal(normalizeFingerprint('nimporte'), null);
  const env = { JWT_SECRET: 'x'.repeat(40), MASTER_ENCRYPTION_KEY: 'e'.repeat(64) };
  assert.equal(loadConfig(env).satellitePort, 3001);
  assert.ok(checkConfig(loadConfig({ ...env, PORT: '4000', OLOGICOS_SATELLITE_PORT: '4000' })).errors.some((e) => /OLOGICOS_SATELLITE_PORT/.test(e)));
  assert.equal(checkConfig(loadConfig(env)).errors.length, 0);
});
