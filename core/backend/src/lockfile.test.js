// `npm ci` (image Docker, staging de l'auto-updater) échoue si un workspace manque au lockfile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const json = (p) => JSON.parse(readFileSync(root + p, 'utf8'));

const ROOTS = ['modules', 'modules-homelab', 'modules-pro', 'modules-enterprise'];

test('chaque workspace de modules*/ figure dans package-lock.json', () => {
  const lock = json('package-lock.json').packages;
  const dirs = ROOTS.filter((r) => existsSync(root + r))
    .flatMap((r) => readdirSync(root + r).filter((d) => d !== '_template' && existsSync(`${root}${r}/${d}/package.json`)).map((d) => `${r}/${d}`));
  assert.ok(dirs.length >= 5); // modules/ seul suffit : les éditions optionnelles peuvent manquer
  const missing = dirs.filter((d) => {
    const { name } = json(`${d}/package.json`);
    return !lock[d] || lock[`node_modules/${name}`]?.resolved !== d;
  });
  assert.deepEqual(missing, [], 'lancez `npm install --package-lock-only`');
});
