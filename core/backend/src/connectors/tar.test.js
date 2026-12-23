import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { tarFiles } from './tar.js';
import { createDockerConnector } from './docker.js';

test('archive lisible par tar système, contenu intact', () => {
  const buf = tarFiles([{ name: 'a.yml', content: 'x: é\n' }, { name: 'b.json', content: '{}', mode: 0o600 }]);
  const listing = execFileSync('tar', ['-tvf', '-'], { input: buf }).toString();
  assert.match(listing, /-rw-r--r--.*a\.yml/);
  assert.match(listing, /-rw-------.*b\.json/);
  assert.equal(execFileSync('tar', ['-xOf', '-', 'a.yml'], { input: buf }).toString(), 'x: é\n');
});

test('noms et tailles hors bornes refusés', () => {
  for (const name of ['../x', 'a/b', '..', '.', '']) assert.throws(() => tarFiles([{ name, content: '' }]), { code: 'INVALID' }, name);
  assert.throws(() => tarFiles([]), { code: 'INVALID' });
  assert.throws(() => tarFiles([{ name: 'big', content: Buffer.alloc(1024 * 1024 + 1) }]), { code: 'INVALID' });
});

test('putArchive : chemin validé, archive transmise au conteneur', async () => {
  const sent = [];
  const connector = createDockerConnector({ dockerFactory: () => ({ getContainer: () => ({ putArchive: async (b, o) => sent.push([b, o]) }) }) });
  const d = connector.client({ connectionType: 'tcp-proxy', host: 'h' });
  await d.putArchive('abc', { path: '/etc/traefik/dynamic', files: [{ name: 'a.yml', content: 'x' }] });
  assert.deepEqual(sent[0][1], { path: '/etc/traefik/dynamic' });
  await assert.rejects(d.putArchive('abc', { path: '/etc/../x', files: [{ name: 'a', content: '' }] }), { code: 'INVALID_TARGET' });
  await assert.rejects(d.putArchive('abc', { path: 'rel', files: [{ name: 'a', content: '' }] }), { code: 'INVALID_TARGET' });
  await connector.close?.();
});
