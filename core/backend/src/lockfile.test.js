// `npm ci` (image Docker, staging de l'auto-updater) échoue si un workspace manque au lockfile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const json = (p) => JSON.parse(readFileSync(root + p, 'utf8'));

test('chaque workspace de modules/ figure dans package-lock.json', () => {
  const lock = json('package-lock.json').packages;
  const dirs = readdirSync(root + 'modules').filter((d) => d !== '_template' && existsSync(`${root}modules/${d}/package.json`));
  assert.ok(dirs.length > 10);
  const missing = dirs.filter((d) => {
    const { name } = json(`modules/${d}/package.json`);
    return !lock[`modules/${d}`] || lock[`node_modules/${name}`]?.resolved !== `modules/${d}`;
  });
  assert.deepEqual(missing, [], 'lancez `npm install --package-lock-only`');
});
