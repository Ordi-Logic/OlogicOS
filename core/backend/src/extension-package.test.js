// Extension navigateur (extension/) : manifestes produits, adresse de serveur acceptée, traductions complètes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { manifestFor } from '../../../scripts/build-extension.mjs';
import { hostPattern, pageOrigin, serverOrigin } from '../../../extension/lib.js';

const dir = new URL('../../../extension/', import.meta.url);
const read = (f) => readFileSync(new URL(f, dir), 'utf8');
const base = JSON.parse(read('manifest.json'));

test('serveur : HTTPS obligatoire, sauf la machine elle-même', () => {
  assert.equal(serverOrigin('nas.lan:3443/chemin?x'), 'https://nas.lan:3443');
  assert.equal(serverOrigin('http://localhost:3000'), 'http://localhost:3000');
  for (const bad of ['http://nas.lan', 'https://u:p@nas.lan', 'ftp://nas.lan', 'javascript:alert(1)', '']) assert.equal(serverOrigin(bad), null, bad);
  assert.equal(hostPattern('https://nas.lan:3443'), 'https://nas.lan/*');
  assert.equal(pageOrigin('chrome://settings'), null);
  assert.equal(pageOrigin('https://a.b:8/c'), 'https://a.b:8');
});

test('manifestes : aucun accès aux sites d\'office, une forme par navigateur', () => {
  assert.equal(base.host_permissions, undefined);
  assert.equal(base.content_scripts, undefined);
  assert.deepEqual(manifestFor('chrome', base, '1.2.3').background, { service_worker: 'background.js', type: 'module' });
  const firefox = manifestFor('firefox', base, '1.2.3');
  assert.deepEqual(firefox.background.scripts, ['background.js']);
  assert.ok(firefox.browser_specific_settings.gecko.id);
});

test('traductions FR et EN complètes, clés utilisées présentes', () => {
  const [fr, en] = ['fr', 'en'].map((l) => JSON.parse(read(`_locales/${l}/messages.json`)));
  assert.deepEqual(Object.keys(fr).sort(), Object.keys(en).sort());
  const sources = readdirSync(dir).filter((f) => /\.(js|html|json)$/.test(f)).map(read).join('\n');
  const used = [...sources.matchAll(/(?:\bt\('|data-i18n(?:-placeholder)?="|__MSG_)([A-Za-z_]+?)(?:'|"|__)/g)].map((m) => m[1]);
  assert.ok(used.length > 30);
  assert.deepEqual([...new Set(used)].filter((k) => !fr[k]), []);
});
