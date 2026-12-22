// Catalogues des dossiers de modules (modules*/catalog.json) : à jour, sans id en double entre racines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildAll } from '../../../scripts/generate-catalog.js';

test('chaque catalog.json est synchronisé avec les module.json (npm run catalog)', async () => {
  for (const { file, content } of await buildAll()) {
    assert.equal(await readFile(file, 'utf8').catch(() => null), content, `${file} désynchronisé : lancez \`npm run catalog\``);
  }
});

test('un id de module n\'apparaît que dans une seule racine', async () => {
  const seen = new Map();
  for (const { file, content } of await buildAll()) {
    for (const m of JSON.parse(content).modules) {
      assert.ok(!seen.has(m.id), `${m.id} présent dans ${seen.get(m.id)} et ${file}`);
      seen.set(m.id, file);
    }
  }
  assert.ok(seen.size >= 40);
});
