import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isForbiddenAddress, validateHttpUrl, assertSafeHost } from './net-guard.js';

test('métadonnées et lien-local refusés sous toutes leurs écritures', async () => {
  for (const url of ['http://169.254.169.254/', 'http://[::ffff:169.254.169.254]/', 'http://[::ffff:a9fe:a9fe]/', 'http://[0:0:0:0:0:ffff:a9fe:a9fe]/',
    'http://[fe80::1]/', 'http://[fd00:ec2:0:0:0:0:0:254]/', 'http://[::]/', 'http://0.0.0.0/', 'http://metadata.google.internal./', 'http://2852039166/']) {
    assert.equal(validateHttpUrl(url), 'url_forbidden', url);
  }
  for (const address of ['::ffff:169.254.1.2', '::ffff:a9fe:0102', 'fe80::1%eth0']) assert.equal(isForbiddenAddress(address), true, address);
  await assert.rejects(assertSafeHost('[::ffff:a9fe:a9fe]'), (e) => e.code === 'INVALID_TARGET');
});

test('réseau local et noms ordinaires toujours permis', () => {
  for (const h of ['192.168.1.10', '10.0.0.1', '127.0.0.1', '[::ffff:c0a8:10a]', '[fd12::1]', 'minio.lan', 'metadata.example.com']) assert.equal(isForbiddenAddress(h), false, h);
});
