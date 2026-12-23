// `npm ci` (image Docker, staging de l'auto-updater) échoue si un workspace manque au lockfile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const json = (p) => JSON.parse(readFileSync(root + p, 'utf8'));

test('chaque workspace de modules/ figure dans package-lock.json', () => {
  const lock = json('package-lock.json').packages;
  const dirs = readdirSync(root + 'modules').filter((d) => d !== '_template' && existsSync(`${root}modules/${d}/package.json`)).map((d) => `modules/${d}`);
  assert.ok(dirs.length >= 5);
  const missing = dirs.filter((d) => {
    const { name } = json(`${d}/package.json`);
    return !lock[d] || lock[`node_modules/${name}`]?.resolved !== d;
  });
  assert.deepEqual(missing, [], 'lancez `npm install --package-lock-only`');
});

// Les éditions optionnelles sont des sous-modules, absents d'une release : le lockfile ne doit pas les citer (`npm ci` échouerait).
test('package-lock.json ne référence aucune édition optionnelle', () => {
  const found = Object.entries(json('package-lock.json').packages)
    .filter(([k, v]) => k.startsWith('modules-') || String(v.resolved ?? '').startsWith('modules-')).map(([k]) => k);
  assert.deepEqual(found, [], 'générez le lockfile sans sous-modules (`git submodule deinit`), ou installez avec `npm install --no-save`');
});
